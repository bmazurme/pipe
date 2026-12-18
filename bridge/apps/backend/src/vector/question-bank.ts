import { findSkill } from './taxonomy';

// The interview's questions. Each asks for a case that happened, not for a mark out of five: a self-assessment says how the owner feels about themselves,
// an account of the last deal or the last outage says what they did. Two per skill, so that a skill can be asked again from another side. A template id is
// stable (it is what «already asked» is remembered by); rewording a question keeps its id, a different question gets a new one.

export interface QuestionTemplate {
  id: string;
  skillId: string;
  text: string;
}

export const QUESTION_BANK: readonly QuestionTemplate[] = [
  // technical
  {
    id: 'tech-backend-1',
    skillId: 'technical.backend',
    text: 'Расскажите о последней серверной задаче, в которой вы сами выбирали решение: что нужно было сделать, что выбрали и от чего отказались.',
  },
  {
    id: 'tech-backend-2',
    skillId: 'technical.backend',
    text: 'Что в серверном коде, который вы писали, пришлось переделывать из-за нагрузки, ошибок или смены требований? Что поняли после этого?',
  },
  {
    id: 'tech-frontend-1',
    skillId: 'technical.frontend',
    text: 'Опишите интерфейс, который вы делали сами: для кого он, какая была самая неудобная часть и как её решили.',
  },
  {
    id: 'tech-frontend-2',
    skillId: 'technical.frontend',
    text: 'Когда вам последний раз приходилось разбираться, почему интерфейс тормозит или ведёт себя странно? Что оказалось причиной?',
  },
  {
    id: 'tech-infra-1',
    skillId: 'technical.infra',
    text: 'Расскажите о последней поломке в инфраструктуре, которую вы разбирали: как узнали, как искали причину, что сделали, чтобы не повторилась.',
  },
  {
    id: 'tech-infra-2',
    skillId: 'technical.infra',
    text: 'Как у вас устроено развёртывание и откат? Что вы бы сделали по-другому, если бы начинали заново?',
  },
  {
    id: 'tech-data-1',
    skillId: 'technical.data',
    text: 'Опишите самую сложную схему данных или запрос, которые вы писали: что хранили, как проверяли, что он работает быстро и верно.',
  },
  {
    id: 'tech-data-2',
    skillId: 'technical.data',
    text: 'Была ли у вас миграция данных, которая могла пойти не так? Как вы её готовили и проверяли?',
  },
  {
    id: 'tech-ai-1',
    skillId: 'technical.ai',
    text: 'Где вы использовали модели (LLM/ML) в работе или проекте? Как проверяли качество и что делали, когда ответ был плохим или модель недоступна?',
  },
  {
    id: 'tech-ai-2',
    skillId: 'technical.ai',
    text: 'Что вы поняли про стоимость и ограничения моделей на практике? Приведите случай, когда это повлияло на решение.',
  },
  {
    id: 'tech-arch-1',
    skillId: 'technical.architecture',
    text: 'Расскажите о решении по устройству системы, о котором вы потом жалели или которым гордитесь: что было на кону и почему.',
  },
  {
    id: 'tech-arch-2',
    skillId: 'technical.architecture',
    text: 'Как вы решаете, где проходят границы между частями системы? Дайте пример, где это получилось хорошо или плохо.',
  },
  {
    id: 'tech-sec-1',
    skillId: 'technical.security',
    text: 'Был ли случай, когда вы находили или закрывали уязвимость или утечку секрета? Что случилось и что изменили в работе после этого?',
  },
  {
    id: 'tech-sec-2',
    skillId: 'technical.security',
    text: 'Как вы храните секреты и разделяете доступы в своих проектах? Что считаете самым слабым местом?',
  },
  {
    id: 'tech-hw-1',
    skillId: 'technical.hardware',
    text: 'Расскажите о проекте с «железом» или САПР (платы, сети, 3D-модель): что собрали, что не получалось и как решили.',
  },
  {
    id: 'tech-hw-2',
    skillId: 'technical.hardware',
    text: 'Что вы делаете, когда устройство или сеть ведут себя непонятно и логов нет? Приведите последний такой случай.',
  },
  // analytical
  {
    id: 'ana-req-1',
    skillId: 'analytical.requirements',
    text: 'Вспомните расплывчатую просьбу заказчика или коллеги. Какими вопросами вы превратили её в понятную задачу и как поняли, что задача выполнена?',
  },
  {
    id: 'ana-req-2',
    skillId: 'analytical.requirements',
    text: 'Был ли случай, когда вы сделали не то, что на самом деле было нужно? Что в разборе требований подвело?',
  },
  {
    id: 'ana-dec-1',
    skillId: 'analytical.decomposition',
    text: 'Как вы разбирали последнюю большую задачу на части? Что пошло в первый шаг и почему именно он?',
  },
  {
    id: 'ana-dec-2',
    skillId: 'analytical.decomposition',
    text: 'Когда план распался на ходу? Что вы изменили и как поняли, что пора?',
  },
  {
    id: 'ana-data-1',
    skillId: 'analytical.data-analysis',
    text: 'Приведите случай, когда цифры подсказали вам неочевидный вывод. Что вы проверили, прежде чем им поверить?',
  },
  {
    id: 'ana-data-2',
    skillId: 'analytical.data-analysis',
    text: 'Когда данные вводили вас в заблуждение? Как вы это обнаружили?',
  },
  {
    id: 'ana-est-1',
    skillId: 'analytical.estimation',
    text: 'Как вы последний раз оценивали сроки или стоимость? Насколько оценка совпала с фактом и почему разошлась или нет?',
  },
  {
    id: 'ana-est-2',
    skillId: 'analytical.estimation',
    text: 'Что вы делаете, когда понимаете, что срок не будет выдержан? Расскажите о конкретном случае.',
  },
  {
    id: 'ana-sys-1',
    skillId: 'analytical.systems',
    text: 'Расскажите о решении, которое дало побочный эффект там, где вы не ожидали. Как вы это увидели и что поняли о системе?',
  },
  {
    id: 'ana-sys-2',
    skillId: 'analytical.systems',
    text: 'Где в процессах, с которыми вы работаете, узкое место? Как вы его нашли?',
  },
  {
    id: 'ana-dcs-1',
    skillId: 'analytical.decisions',
    text: 'Опишите трудное решение, где не хватало данных: какие были варианты, что выбрали, по каким критериям, чем закончилось.',
  },
  {
    id: 'ana-dcs-2',
    skillId: 'analytical.decisions',
    text: 'Как вы фиксируете принятые решения и причины? Приведите случай, когда это пригодилось (или когда не записали и пожалели).',
  },
  // sales
  {
    id: 'sal-disc-1',
    skillId: 'sales.discovery',
    text: 'Расскажите о последнем разговоре с клиентом, где вы выясняли, что ему на самом деле нужно: какие вопросы задали и что узнали неожиданного.',
  },
  {
    id: 'sal-disc-2',
    skillId: 'sales.discovery',
    text: 'Как вы выясняете, кто в компании клиента принимает решение и есть ли бюджет? Приведите случай.',
  },
  {
    id: 'sal-pres-1',
    skillId: 'sales.presentation',
    text: 'Вспомните последнее предложение или демонстрацию клиенту: как вы строили рассказ и что в нём сработало лучше всего?',
  },
  {
    id: 'sal-pres-2',
    skillId: 'sales.presentation',
    text: 'Когда презентация или предложение не сработали? Что вы поняли?',
  },
  {
    id: 'sal-neg-1',
    skillId: 'sales.negotiation',
    text: 'Расскажите о переговорах о цене или условиях: чего хотел клиент, чего вы, на чём сошлись. Какие цифры и сроки?',
  },
  {
    id: 'sal-neg-2',
    skillId: 'sales.negotiation',
    text: 'Какое возражение клиента было самым трудным и как вы с ним справились (или не справились)?',
  },
  {
    id: 'sal-pipe-1',
    skillId: 'sales.pipeline',
    text: 'Сколько сделок вы вели за последний год, какого размера и сколько заняла типичная — от первого контакта до оплаты? Откуда приходили клиенты?',
  },
  {
    id: 'sal-pipe-2',
    skillId: 'sales.pipeline',
    text: 'На каком этапе вы чаще всего теряли сделки? Как это узнали и что поменяли?',
  },
  {
    id: 'sal-rel-1',
    skillId: 'sales.relationships',
    text: 'Есть ли клиент, который вернулся или порекомендовал вас? Что вы делали для этого после сделки?',
  },
  {
    id: 'sal-rel-2',
    skillId: 'sales.relationships',
    text: 'Расскажите о конфликте с клиентом: из-за чего, как вы его разрешили и что осталось после.',
  },
  // industry
  {
    id: 'ind-proc-1',
    skillId: 'industry.processes',
    text: 'Опишите, как в вашей отрасли заявка клиента доходит до результата: этапы, кто участвует, где чаще всего теряется время или деньги.',
  },
  {
    id: 'ind-proc-2',
    skillId: 'industry.processes',
    text: 'Какой отраслевой процесс вы поняли глубже всех? Что в нём неочевидно для человека со стороны?',
  },
  {
    id: 'ind-mod-1',
    skillId: 'industry.modeling',
    text: 'Опишите процесс, который вы разбирали на схему: что получилось, что решили автоматизировать, а что оставили людям.',
  },
  {
    id: 'ind-mod-2',
    skillId: 'industry.modeling',
    text: 'Когда схема процесса на бумаге не совпала с реальностью? Как вы это выяснили?',
  },
  {
    id: 'ind-stk-1',
    skillId: 'industry.stakeholders',
    text: 'Кто в проекте, который вы помните, мог его остановить или ускорить, и как вы работали с их интересами?',
  },
  {
    id: 'ind-stk-2',
    skillId: 'industry.stakeholders',
    text: 'Расскажите о случае, когда интересы участников расходились. Как вы нашли решение?',
  },
  {
    id: 'ind-sys-1',
    skillId: 'industry.systems',
    text: 'С какими учётными системами отрасли (ERP, CRM, документооборот) вы работали или интегрировались? Что было самым трудным?',
  },
  {
    id: 'ind-sys-2',
    skillId: 'industry.systems',
    text: 'Какие форматы данных и документов в вашей отрасли чаще всего создают проблемы при обмене? Приведите пример.',
  },
  {
    id: 'ind-eco-1',
    skillId: 'industry.economics',
    text: 'Из чего складывается цена и маржа в вашей отрасли? Где у клиента основные расходы?',
  },
  {
    id: 'ind-eco-2',
    skillId: 'industry.economics',
    text: 'Какое регулирование или рыночное изменение за последний год больше всего повлияло на ваших клиентов?',
  },
];

export function templateById(id: string): QuestionTemplate | undefined {
  return QUESTION_BANK.find((template) => template.id === id);
}

export function validTemplate(template: QuestionTemplate): boolean {
  return !!findSkill(template.skillId);
}
