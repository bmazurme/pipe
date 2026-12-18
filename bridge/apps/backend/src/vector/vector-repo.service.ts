import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { DeploymentAccessService } from '../auth/deployment-access';
import { LabProjectsService } from '../lab/lab-projects.service';
import { LabRunsService } from '../lab/lab-runs.service';
import {
  TelegramCallbackRegistry,
  TelegramCommandRegistry,
} from '../loop/telegram-callbacks';
import { SecretsService } from '../secrets/secrets.service';
import { TelegramService } from '../telegram/telegram.service';
import { VectorRepoProposal } from './entities/vector-repo-proposal.entity';
import { VectorSprintItem } from './entities/vector-sprint-item.entity';
import {
  type CreateResult,
  type RepoFetcher,
  createGithubRepo,
  getGithubRepo,
  githubLoginOf,
} from './github-repo-create';
import { isValidRepoName, repoDescription, repoNameFor } from './repo-names';
import {
  askKeyboard,
  askText,
  createdText,
  firstTaskText,
  listText,
  manualText,
} from './repo-text';
import { GITHUB_TOKEN_SECRET, GITHUB_TOKEN_SECRET_2 } from './vector-defaults';
import { VectorService } from './vector.service';

const LAB_DELAY_MS = 2_000;
const LIST_LAST = 8;
const MAX_NAME_ARG = 100;
// The states in which the owner may still decide (or decide again).
const OPEN_STATUSES = ['proposed', 'failed', 'manual'];

// Practice projects (VECTOR-PLAN.md, stage 5): the practice item of a sprint offers a repository; nothing is made until the owner presses «Создать». Pool of
// ways, in order: the API with the account's own token (VECTOR_GITHUB_TOKEN), then the same with a second token (VECTOR_GITHUB_TOKEN_2), then the commands
// for the owner to run themselves — any one of them works, and a way that fails is named in the message, not hidden. A repository is private unless the
// owner's setting says otherwise (private by default). After the repository exists it is connected to Lab as a project and gets its first task; either
// of those failing never undoes the repository, it is said and left for the owner.
@Injectable()
export class VectorRepoService implements OnModuleInit {
  private readonly logger = new Logger(VectorRepoService.name);

  constructor(
    private readonly vector: VectorService,
    private readonly telegram: TelegramService,
    @InjectRepository(VectorRepoProposal)
    private readonly proposals: Repository<VectorRepoProposal>,
    @InjectRepository(VectorSprintItem)
    private readonly items: Repository<VectorSprintItem>,
    @Optional() private readonly secrets?: SecretsService,
    @Optional() private readonly access?: DeploymentAccessService,
    @Optional() private readonly labProjects?: LabProjectsService,
    @Optional() private readonly labRuns?: LabRunsService,
    @Optional() private readonly commands?: TelegramCommandRegistry,
    @Optional() private readonly callbacks?: TelegramCallbackRegistry,
  ) {}

  // Swapped in tests; the real one goes to GitHub through the project's proxy.
  fetcher: RepoFetcher | undefined;
  labDelayMs = LAB_DELAY_MS;

  onModuleInit(): void {
    this.callbacks?.register('vrp', (rest) => this.buttonCallback(rest));

    const reg = this.commands;

    if (!reg) return;

    reg.register('/vector_repo', () => this.listCommand());
    reg.register('/vector_repo_name', (args) => this.renameCommand(args));
  }

  // ---- the tokens: a pool of two, read on the server and never sent anywhere but GitHub

  private async tokens(): Promise<string[]> {
    const ownerId = await this.access?.ownerId();

    if (ownerId == null || !this.secrets) return [];

    const out: string[] = [];

    for (const name of [GITHUB_TOKEN_SECRET, GITHUB_TOKEN_SECRET_2]) {
      try {
        const value = await this.secrets.findValueByName(ownerId, name);

        if (value && !out.includes(value)) out.push(value);
      } catch {
        // an unreadable secret is a missing one: the next way of the pool
      }
    }

    return out;
  }

  private async chat(): Promise<string | null> {
    const settings = await this.vector.settings();

    return settings.chatId ?? this.telegram.chatId() ?? null;
  }

  private async say(text: string, keyboard?: unknown): Promise<void> {
    const chatId = await this.chat();

    if (!chatId) {
      this.logger.warn('Vector repo: no chat to answer in');

      return;
    }

    const result = await this.telegram.request('sendMessage', {
      chat_id: chatId,
      text: text.slice(0, 3900),
      disable_web_page_preview: true,
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    });

    if (!result.ok)
      this.logger.warn(
        `Vector repo: Telegram refused a message: ${result.reason}`,
      );
  }

  // ---- proposing

  /** The proposal of a practice item: the one that exists (a second press does not make a second repository) or a new one. */
  async propose(itemId: number, now = new Date()): Promise<VectorRepoProposal> {
    const item = await this.items.findOne({ where: { id: itemId } });

    if (!item || item.kind !== 'practice')
      throw new Error('Это не пункт «практика»');

    const existing = await this.proposals.findOne({
      where: { sprintItemId: item.id },
      order: { id: 'DESC' },
    });

    if (existing && existing.status !== 'dismissed') return existing;

    const settings = await this.vector.settings();

    return this.proposals.save(
      this.proposals.create({
        sprintItemId: item.id,
        skillId: item.skillId,
        name: repoNameFor(item.skillId, now),
        description: repoDescription(item.skillId),
        status: 'proposed',
        isPrivate: settings.newReposPrivate !== false,
      }),
    );
  }

  private async login(tokens: string[]): Promise<string | null> {
    for (const token of tokens) {
      const login = await githubLoginOf(token, this.fetcher);

      if (login) return login;
    }

    const settings = await this.vector.settings();

    return settings.githubLogins?.[0] ?? null;
  }

  private async ask(itemId: number): Promise<string> {
    let proposal: VectorRepoProposal;

    try {
      proposal = await this.propose(itemId);
    } catch (error) {
      return error instanceof Error ? error.message : 'Не получилось';
    }

    if (proposal.status === 'created')
      return `Уже создан: ${proposal.url ?? proposal.repoFullName ?? proposal.name}`;

    if (proposal.status === 'creating') return 'Уже создаётся';

    const settings = await this.vector.settings();

    await this.say(
      askText(proposal, settings.githubLogins?.[0] ?? null),
      askKeyboard(proposal.id),
    );

    return 'Спросил подтверждение';
  }

  // ---- making

  /** What the press of «Создать» does. Idempotent: a second press while it runs, or after it worked, makes nothing. */
  async confirm(id: number): Promise<string> {
    // One atomic step decides who makes it: a second press, or two at once, finds the status already moved and makes nothing.
    const claimed = await this.proposals.update(
      { id, status: In(OPEN_STATUSES) },
      { status: 'creating', confirmedAt: new Date(), error: null },
    );

    const proposal = await this.proposals.findOne({ where: { id } });

    if (!proposal) return 'Это предложение уже забыто';

    if (!claimed.affected) {
      return proposal.status === 'created'
        ? `Уже создан: ${proposal.url ?? proposal.name}`
        : proposal.status === 'creating'
          ? 'Уже создаётся'
          : 'Это предложение закрыто';
    }

    try {
      await this.make(proposal);
    } catch (error) {
      // Whatever happened, the press is not left hanging in `creating`.
      const reason = error instanceof Error ? error.message : String(error);

      await this.proposals.update(
        { id },
        { status: 'failed', error: reason.slice(0, 300) },
      );
      await this.say(
        `Vector: репозиторий ${proposal.name} не создан — ${reason.slice(0, 200)}.\n\nЧТО СДЕЛАТЬ: нажмите «Создать» ещё раз (/vector_repo) или создайте вручную: gh repo create <ваш-логин>/${proposal.name} --private --add-readme`,
      );

      return 'Не получилось';
    }

    return 'Принято';
  }

  private async make(proposal: VectorRepoProposal): Promise<void> {
    const tokens = await this.tokens();
    const reasons: string[] = [];

    if (!isValidRepoName(proposal.name))
      throw new Error(`имя «${proposal.name.slice(0, 40)}» не годится`);

    if (tokens.length === 0)
      reasons.push('нет токена VECTOR_GITHUB_TOKEN в Secrets');

    for (const [index, token] of tokens.entries()) {
      const result = await createGithubRepo(
        token,
        {
          name: proposal.name,
          description: proposal.description,
          isPrivate: proposal.isPrivate,
        },
        this.fetcher,
      );

      if (result.ok) {
        await this.created(proposal, token, result);

        return;
      }

      if (result.kind === 'exists') {
        const adopted = await this.adopt(proposal, token);

        if (adopted) return;

        await this.fail(
          proposal,
          `имя ${proposal.name} уже занято`,
          `Vector: имя ${proposal.name} на GitHub уже занято.\n\nЧТО СДЕЛАТЬ: выберите другое: /vector_repo_name ${proposal.id} <имя> — и нажмите «Создать» снова.`,
        );

        return;
      }

      if (result.kind === 'invalid') {
        await this.fail(
          proposal,
          result.reason,
          `Vector: ${result.reason}.\n\nЧТО СДЕЛАТЬ: другое имя: /vector_repo_name ${proposal.id} <имя>.`,
        );

        return;
      }

      reasons.push(`токен ${index + 1}: ${result.reason}`);
    }

    // The last way of the pool: the commands for the owner.
    await this.proposals.update(
      { id: proposal.id },
      {
        status: 'manual',
        method: 'manual',
        error: reasons.join('; ').slice(0, 300),
      },
    );
    await this.say(manualText(proposal, await this.login(tokens), reasons));
  }

  private async fail(
    proposal: VectorRepoProposal,
    error: string,
    message: string,
  ): Promise<void> {
    await this.proposals.update(
      { id: proposal.id },
      { status: 'failed', error: error.slice(0, 300) },
    );
    await this.say(message);
  }

  // A name that is taken is ours when the repository has the privacy asked for, was made after the proposal, and the token sees it: the press that made it died
  // before it wrote the result down. Anything else is somebody's own repository and is left alone.
  private async adopt(
    proposal: VectorRepoProposal,
    token: string,
  ): Promise<boolean> {
    const login = await githubLoginOf(token, this.fetcher);

    if (!login) return false;

    const repo = await getGithubRepo(
      token,
      `${login}/${proposal.name}`,
      this.fetcher,
    );

    if (
      !repo ||
      !proposal.confirmedAt ||
      !repo.createdAt ||
      repo.createdAt < proposal.createdAt ||
      repo.isPrivate !== proposal.isPrivate
    )
      return false;

    await this.created(proposal, token, {
      ok: true,
      fullName: repo.fullName,
      url: repo.url,
      defaultBranch: repo.defaultBranch,
      isPrivate: repo.isPrivate,
    });

    return true;
  }

  private async created(
    proposal: VectorRepoProposal,
    token: string,
    result: Extract<CreateResult, { ok: true }>,
  ): Promise<void> {
    await this.proposals.update(
      { id: proposal.id },
      {
        status: 'created',
        method: 'api',
        repoFullName: result.fullName,
        url: result.url,
        error: null,
      },
    );

    const notes = await this.connectToLab(proposal, token, result);

    await this.say(
      createdText({ ...proposal, url: result.url }, notes, result.isPrivate),
    );
  }

  // The repository exists; Lab gets it as a project and a first task. Each step may fail without taking back what came before — and says so.
  private async connectToLab(
    proposal: VectorRepoProposal,
    token: string,
    result: Extract<CreateResult, { ok: true }>,
  ): Promise<string[]> {
    if (!this.labProjects || !this.labRuns)
      return [
        'Lab здесь недоступен: подключите проект вручную (Lab → Проекты).',
      ];

    const ownerId = await this.access?.ownerId();

    if (ownerId == null)
      return ['Не знаю владельца: подключите проект вручную (Lab → Проекты).'];

    // GitHub finishes the first commit a moment after it answers.
    if (this.labDelayMs > 0)
      await new Promise((resolve) => setTimeout(resolve, this.labDelayMs));

    let projectId: number;
    let canWrite = false;

    try {
      const project = await this.labProjects.create(ownerId, {
        name: proposal.name,
        repo: result.fullName,
        token,
        baseBranch: result.defaultBranch,
      });

      projectId = project.id;
      canWrite = project.canWrite;
      await this.proposals.update(
        { id: proposal.id },
        { labProjectId: projectId },
      );
    } catch (error) {
      return [
        `Lab: проект не подключился (${(error instanceof Error ? error.message : String(error)).slice(0, 160)}).`,
        'ЧТО СДЕЛАТЬ: Lab → Проекты → добавить репозиторий вручную.',
      ];
    }

    if (!canWrite)
      return [
        'Lab: проект подключён, но токен не может писать в репозиторий — первую задачу не запускаю.',
        'ЧТО СДЕЛАТЬ: Lab → Проекты → проверить подключение (токену нужны Contents и Pull requests — чтение и запись).',
      ];

    try {
      const item = proposal.sprintItemId
        ? await this.items.findOne({ where: { id: proposal.sprintItemId } })
        : null;
      const run = await this.labRuns.start(ownerId, {
        projectId,
        task: firstTaskText(
          proposal.skillId,
          item?.title ?? proposal.description,
        ),
        model: 'auto',
      });

      await this.proposals.update({ id: proposal.id }, { labRunId: run.id });

      return [
        `Lab: проект подключён, первая задача запущена (запуск #${run.id}): каркас и список задач придут пулл-реквестом.`,
      ];
    } catch (error) {
      return [
        `Lab: проект подключён, но первая задача не запустилась (${(error instanceof Error ? error.message : String(error)).slice(0, 160)}).`,
        'ЧТО СДЕЛАТЬ: Lab → запустить задачу вручную: README и список задач.',
      ];
    }
  }

  // ---- buttons and commands

  async buttonCallback(rest: string): Promise<string> {
    const match = /^(ask|yes|no):(\d{1,10})$/.exec(rest);

    if (!match) return 'Не понял кнопку';

    const id = Number(match[2]);

    if (match[1] === 'ask') return this.ask(id);

    if (match[1] === 'yes') return this.confirm(id);

    const result = await this.proposals.update(
      { id, status: In(OPEN_STATUSES) },
      { status: 'dismissed' },
    );

    return result.affected ? 'Хорошо, не создаю' : 'Уже поздно: это закрыто';
  }

  private async listCommand(): Promise<string> {
    const rows = await this.proposals.find({
      order: { id: 'DESC' },
      take: LIST_LAST,
    });

    return listText(rows.reverse());
  }

  private async renameCommand(args: string): Promise<string> {
    const match = /^(\d{1,10})\s+(\S+)$/.exec(args.trim());

    if (!match || match[2].length > MAX_NAME_ARG)
      return 'Формат: /vector_repo_name <номер> <имя> (латиница, цифры, - _ .)';

    if (!isValidRepoName(match[2]))
      return 'Имя не годится: латиница, цифры, - _ . — начинается с буквы или цифры, без «..» и без «.git» на конце.';

    const result = await this.proposals.update(
      { id: Number(match[1]), status: In(OPEN_STATUSES) },
      { name: match[2], status: 'proposed', error: null },
    );

    return result.affected
      ? `Имя изменено на ${match[2]}. Подтвердите кнопкой «Создать» под пунктом спринта или после /vector_repo.`
      : 'Такого предложения нет, или оно уже создано/закрыто.';
  }
}
