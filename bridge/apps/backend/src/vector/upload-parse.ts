import { strFromU8, unzipSync } from 'fflate';

// Reads what the owner uploads to Vector: a CV as text, HTML or .docx, or a LinkedIn «Get a copy of your data» archive (a zip of CSV files). Pure: bytes in,
// documents out; nothing is written anywhere, and the file itself is never kept — only the evidence made from it (upload-evidence.ts) is.
// A PDF is refused on purpose: there is no PDF reader here, and a guess at the text of one would put garbage into the profile.

/** A file that cannot be used, with a reason the owner can act on. */
export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413 | 415 = 400,
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

export type UploadKind = 'cv' | 'linkedin';
export type DocRole =
  'text' | 'skills' | 'positions' | 'certifications' | 'profile';

export interface UploadDoc {
  /** The file's name inside the upload (no folders). */
  name: string;
  role: DocRole;
  /** The whole text, for a `text` document or a profile. */
  text: string;
  /** Rows of a CSV (header → cell), for the table documents. */
  rows: Array<Record<string, string>>;
}

export interface ParsedUpload {
  kind: UploadKind;
  docs: UploadDoc[];
  /** Files of an archive that were not used (and why in a word), so the owner sees what was left out. */
  skipped: string[];
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_ENTRIES = 300;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;
export const MAX_TEXT_CHARS = 200_000;
const MAX_ROWS = 2_000;

// The files of a LinkedIn export that say something about skills, by their (lower-case) names.
const LINKEDIN_FILES: Record<string, Exclude<DocRole, 'text'>> = {
  'skills.csv': 'skills',
  'positions.csv': 'positions',
  'certifications.csv': 'certifications',
  'profile.csv': 'profile',
};

const TEXT_EXTENSIONS = ['.txt', '.md', '.markdown'];

function extensionOf(name: string): string {
  const at = name.lastIndexOf('.');

  return at === -1 ? '' : name.slice(at).toLowerCase();
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** RFC 4180 enough for LinkedIn's files: quoted cells, doubled quotes, line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];

    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }

      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;

      row.push(cell);
      cell = '';

      if (row.some((value) => value.trim() !== '')) rows.push(row);

      row = [];
    } else {
      cell += char;
    }
  }

  row.push(cell);

  if (row.some((value) => value.trim() !== '')) rows.push(row);

  return rows;
}

// The header names each LinkedIn file has; a note line above the table («Notes: …») is skipped by looking for the first row that has one of them.
const HEADERS: Record<Exclude<DocRole, 'text'>, string[]> = {
  skills: ['name'],
  positions: ['title', 'company name'],
  certifications: ['name', 'authority'],
  profile: ['headline', 'summary'],
};

/** A CSV as records: the header row is the first one that has a column this kind of file is known to have. */
export function csvRecords(
  text: string,
  role: Exclude<DocRole, 'text'>,
): Array<Record<string, string>> {
  const rows = parseCsv(text);
  const known = HEADERS[role];
  const at = rows.findIndex((row) =>
    row.some((cell) => known.includes(cell.trim().toLowerCase())),
  );

  if (at === -1) return [];

  const header = rows[at].map((cell) => cell.trim().toLowerCase());

  return rows.slice(at + 1, at + 1 + MAX_ROWS).map((row) => {
    const record: Record<string, string> = {};

    header.forEach((name, index) => {
      if (name) record[name] = (row[index] ?? '').trim();
    });

    return record;
  });
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

/** Visible text of an HTML page or of a docx's XML: tags dropped, block ends kept as line breaks, scripts and styles removed. Nothing is ever executed. */
export function stripMarkup(markup: string): string {
  return markup
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|w:p)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (entity) => ENTITIES[entity])
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function textDoc(name: string, text: string): UploadDoc {
  return { name, role: 'text', text: text.slice(0, MAX_TEXT_CHARS), rows: [] };
}

function tableDoc(
  name: string,
  role: Exclude<DocRole, 'text'>,
  text: string,
): UploadDoc {
  const rows = csvRecords(text, role);

  return {
    name,
    role,
    // A profile is prose (headline + summary): it is read as text too.
    text:
      role === 'profile'
        ? rows
            .map((row) => `${row.headline ?? ''}\n${row.summary ?? ''}`)
            .join('\n')
            .slice(0, MAX_TEXT_CHARS)
        : '',
    rows,
  };
}

function unzipLimited(data: Uint8Array): Record<string, Uint8Array> {
  let entries = 0;
  let declared = 0;

  try {
    return unzipSync(data, {
      filter: (file) => {
        if (file.name.endsWith('/')) return false;

        entries += 1;
        declared += file.originalSize;

        if (entries > MAX_ENTRIES)
          throw new UploadError(`В архиве больше ${MAX_ENTRIES} файлов.`, 413);

        if (file.originalSize > MAX_ENTRY_BYTES)
          throw new UploadError(
            `«${baseName(file.name)}» после распаковки слишком велик.`,
            413,
          );

        if (declared > MAX_TOTAL_BYTES)
          throw new UploadError('Архив после распаковки слишком велик.', 413);

        return true;
      },
    });
  } catch (error) {
    if (error instanceof UploadError) throw error;

    throw new UploadError('Архив повреждён или это не zip.');
  }
}

function fromLinkedinZip(data: Uint8Array): ParsedUpload {
  const files = unzipLimited(data);
  const docs: UploadDoc[] = [];
  const skipped: string[] = [];

  for (const [path, bytes] of Object.entries(files)) {
    const name = baseName(path);
    const role = LINKEDIN_FILES[name.toLowerCase()];

    if (!role) {
      skipped.push(name);
      continue;
    }

    docs.push(tableDoc(name, role, strFromU8(bytes)));
  }

  if (docs.length === 0) {
    throw new UploadError(
      'В архиве нет файлов LinkedIn (Skills.csv, Positions.csv, Certifications.csv, Profile.csv). Это точно выгрузка «Get a copy of your data»?',
    );
  }

  return { kind: 'linkedin', docs, skipped };
}

function fromDocx(name: string, data: Uint8Array): ParsedUpload {
  const files = unzipLimited(data);
  const body = files['word/document.xml'];

  if (!body) throw new UploadError('В .docx нет текста документа.');

  return {
    kind: 'cv',
    docs: [textDoc(name, stripMarkup(strFromU8(body)))],
    skipped: [],
  };
}

/** What a file is, by its name and its first bytes, and the documents in it. Throws UploadError (with the HTTP status to answer) for what cannot be used. */
export function parseUpload(fileName: string, data: Uint8Array): ParsedUpload {
  const name = baseName(fileName);
  const extension = extensionOf(name);

  if (data.length === 0) throw new UploadError('Файл пустой.');

  if (data.length > MAX_UPLOAD_BYTES)
    throw new UploadError('Файл больше 10 МБ.', 413);

  // «%PDF» whatever the extension says.
  if (
    extension === '.pdf' ||
    (data[0] === 0x25 &&
      data[1] === 0x50 &&
      data[2] === 0x44 &&
      data[3] === 0x46)
  ) {
    throw new UploadError(
      'PDF пока не читается. Сохраните резюме как .txt, .html или .docx, либо загрузите выгрузку LinkedIn (zip).',
      415,
    );
  }

  if (extension === '.zip') return fromLinkedinZip(data);

  if (extension === '.docx') return fromDocx(name, data);

  if (extension === '.html' || extension === '.htm') {
    return {
      kind: 'cv',
      docs: [textDoc(name, stripMarkup(strFromU8(data)))],
      skipped: [],
    };
  }

  if (TEXT_EXTENSIONS.includes(extension)) {
    return {
      kind: 'cv',
      docs: [textDoc(name, strFromU8(data))],
      skipped: [],
    };
  }

  if (extension === '.csv') {
    const role = LINKEDIN_FILES[name.toLowerCase()];

    if (!role) {
      throw new UploadError(
        'Этот .csv не из выгрузки LinkedIn (ждём Skills.csv, Positions.csv, Certifications.csv или Profile.csv).',
        415,
      );
    }

    return {
      kind: 'linkedin',
      docs: [tableDoc(name, role, strFromU8(data))],
      skipped: [],
    };
  }

  throw new UploadError(
    'Не знаю такой файл. Годятся: .txt, .md, .html, .docx (резюме) и .zip или .csv из выгрузки LinkedIn.',
    415,
  );
}
