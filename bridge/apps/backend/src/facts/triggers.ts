// (JavaScript's \w and \b know only Latin letters, hence the explicit [а-яё]: the endings of Russian words.)
// Which words in a task call for which source. Deliberately narrow: a wrong guess costs an API call and a block of text the run did not need, so a bare
// «CI» or «плата» in passing is not enough — the phrase has to be about the state of the thing.

const has = (task: string, ...patterns: RegExp[]) =>
  patterns.some((pattern) => pattern.test(task));

// The state of CI and of the pull requests.
export function wantsRepoState(task: string): boolean {
  return has(
    task,
    /\b(?:CI|ci)\b.{0,40}\b(?:state|status|red|green|failing|passing)\b/i,
    /(?:состояни[а-яё]*|статус[а-яё]*|результат[а-яё]*|что\s+с)\s+(?:у\s+)?(?:CI|ci|сборк[а-яё]*|пайплайн[а-яё]*|пулл?-?реквест[а-яё]*|PR\b)/i,
    /(?:красн[а-яё]+|упавш[а-яё]+|упал[а-яё]*|зелён[а-яё]+|зелен[а-яё]+)\s+(?:CI|ci|сборк[а-яё]*|пайплайн[а-яё]*|тест[а-яё]*)/i,
    /(?:(?:CI|ci|сборк[а-яё]*|пайплайн[а-яё]*)\s+(?:красн[а-яё]+|упал[а-яё]*|зелён[а-яё]+|зелен[а-яё]+|прошёл|прошел|прошла|падает))/i,
    /открыт[а-яё]+\s+(?:PR\b|пулл?-?реквест[а-яё]*|pull\s+requests?)/i,
    /\bopen\s+(?:PRs?|pull\s+requests?)\b/i,
    /(?:какие|сколько|список|что)\s+(?:сейчас\s+)?(?:висит|открыт[а-яё]*|ждут\s+слияния)\b.{0,20}(?:PR\b|пулл?-?реквест[а-яё]*)/i,
    /(?:висящ[а-яё]+|ждущ[а-яё]+\s+слияния)\s+(?:PR\b|пулл?-?реквест[а-яё]*)/i,
  );
}

// The limits of the Claude plan the workers run on.
export function wantsClaudeLimits(task: string): boolean {
  return has(
    task,
    /(?:лимит[а-яё]*|квот[а-яё]*|остаток|остатк[а-яё]+)\s+.{0,40}(?:Claude|клод[а-яё]*|подписк[а-яё]*|тариф[а-яё]*)/i,
    /(?:Claude|клод[а-яё]*|подписк[а-яё]*|тариф[а-яё]*)\s+.{0,40}(?:лимит[а-яё]*|квот[а-яё]*|остаток|остатк[а-яё]+)/i,
    /(?:сколько|хватит\s+ли)\s+.{0,30}(?:осталось|лимит[а-яё]*|квот[а-яё]*)/i,
    /\b(?:usage|rate)\s+limits?\b/i,
    /\bClaude\b.{0,40}\b(?:limits?|quota)\b/i,
  );
}

// The boards, the releases that went out and the backup.
export function wantsClusterState(task: string): boolean {
  return has(
    task,
    /(?:состояни[а-яё]*|статус[а-яё]*|живы[а-яё]*|работа[а-яё]+|упал[а-яё]*|не\s+отвеча[а-яё]+)\s+.{0,30}(?:плат[а-яё]*|ноды?|нод[а-яё]*|кластер[а-яё]*|Swarm|Raspberry|Pi\b)/i,
    /(?:плат[а-яё]*|ноды?|нод[а-яё]*|кластер[а-яё]*)\s+(?:живы[а-яё]*|работа[а-яё]+|упал[а-яё]*|не\s+отвеча[а-яё]+|в\s+порядке)/i,
    /(?:бэкап[а-яё]*|резервн[а-яё]+\s+коп[а-яё]+|backup[а-яё]*)\s+.{0,30}(?:когда|свеж[а-яё]+|послед[а-яё]+|статус[а-яё]*|состояни[а-яё]*|делал[а-яё]*|есть)/i,
    /(?:когда|свеж[а-яё]+|послед[а-яё]+)\s+.{0,20}(?:бэкап[а-яё]*|backup[а-яё]*)/i,
    /(?:послед[а-яё]+|свеж[а-яё]+)\s+(?:деплой[а-яё]*|релиз[а-яё]*|выкатк[а-яё]*)/i,
    /(?:деплой|релиз|выкатк[а-яё]*)\s+.{0,30}(?:прошёл|прошел|откатил[а-яё]*|упал|удался|удалс[а-яё]+)/i,
    /(?:прошёл|прошел|удался|откатил[а-яё]*)\s+ли\s+(?:деплой|релиз|выкатк[а-яё]*)/i,
  );
}
