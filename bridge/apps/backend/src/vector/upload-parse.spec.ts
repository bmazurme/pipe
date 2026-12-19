import { strToU8, zipSync } from 'fflate';

import {
  UploadError,
  csvRecords,
  parseCsv,
  parseUpload,
  stripMarkup,
} from './upload-parse';

const bytes = (text: string) => strToU8(text);

function fails(run: () => unknown): UploadError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(UploadError);

    return error as UploadError;
  }

  throw new Error('expected an UploadError');
}

describe('parseCsv', () => {
  it('reads quoted cells, doubled quotes and line breaks inside quotes', () => {
    const rows = parseCsv('a,b\r\n"x, y","say ""hi"""\n"two\nlines",z\n');

    expect(rows).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['two\nlines', 'z'],
    ]);
  });

  it('drops the BOM and blank lines', () => {
    expect(parseCsv('\uFEFFName\n\nGo\n')).toEqual([['Name'], ['Go']]);
  });
});

describe('csvRecords', () => {
  it('skips a note above the table and lower-cases the headers', () => {
    const rows = csvRecords(
      'Notes:\n"When exporting, some rows are missing"\n\nCompany Name,Title,Started On\nAcme,Sales lead,Jan 2020\n',
      'positions',
    );

    expect(rows).toEqual([
      { 'company name': 'Acme', title: 'Sales lead', 'started on': 'Jan 2020' },
    ]);
  });

  it('is empty when there is no known header', () => {
    expect(csvRecords('foo,bar\n1,2\n', 'skills')).toEqual([]);
  });
});

describe('stripMarkup', () => {
  it('keeps the visible text and the block breaks, drops scripts and entities', () => {
    const text = stripMarkup(
      '<html><style>p{}</style><script>alert(1)</script><p>Node &amp; SQL</p><p>Продажи</p></html>',
    );

    expect(text).toBe('Node & SQL\nПродажи');
  });
});

describe('parseUpload', () => {
  it('reads a text CV', () => {
    const parsed = parseUpload('Резюме.txt', bytes('Работал с Node.js'));

    expect(parsed.kind).toBe('cv');
    expect(parsed.docs[0]).toMatchObject({
      name: 'Резюме.txt',
      role: 'text',
      text: 'Работал с Node.js',
    });
  });

  it('reads an HTML CV as its visible text', () => {
    const parsed = parseUpload(
      'cv.html',
      bytes('<body><h1>Backend</h1><p>Docker</p></body>'),
    );

    expect(parsed.docs[0].text).toBe('Backend\nDocker');
  });

  it('reads a docx through its document.xml', () => {
    const docx = zipSync({
      'word/document.xml': bytes(
        '<w:document><w:p><w:t>Kubernetes</w:t></w:p><w:p><w:t>Переговоры</w:t></w:p></w:document>',
      ),
    });
    const parsed = parseUpload('cv.docx', docx);

    expect(parsed.kind).toBe('cv');
    expect(parsed.docs[0].text).toBe('Kubernetes\nПереговоры');
  });

  it('refuses a docx without text', () => {
    expect(
      fails(() => parseUpload('x.docx', zipSync({ 'a.txt': bytes('a') })))
        .status,
    ).toBe(400);
  });

  it('reads the files of a LinkedIn archive and lists what it left out', () => {
    const zip = zipSync({
      'Basic_LinkedInDataExport/Skills.csv': bytes('Name\nGo\nDocker\n'),
      'Basic_LinkedInDataExport/Positions.csv': bytes(
        'Company Name,Title,Description,Location,Started On,Finished On\nAcme,Engineer,,,Jan 2020,\n',
      ),
      'Basic_LinkedInDataExport/Messages.csv': bytes('a,b\n1,2\n'),
    });
    const parsed = parseUpload('linkedin.zip', zip);

    expect(parsed.kind).toBe('linkedin');
    expect(parsed.docs.map((doc) => doc.role).sort()).toEqual([
      'positions',
      'skills',
    ]);
    expect(parsed.skipped).toEqual(['Messages.csv']);
  });

  it('reads one table of the export', () => {
    const parsed = parseUpload('Skills.csv', bytes('Name\nSQL\n'));

    expect(parsed.kind).toBe('linkedin');
    expect(parsed.docs[0].rows).toEqual([{ name: 'SQL' }]);
  });

  it('refuses an archive with nothing of LinkedIn in it', () => {
    const error = fails(() =>
      parseUpload('a.zip', zipSync({ 'readme.txt': bytes('hi') })),
    );

    expect(error.message).toContain('нет файлов LinkedIn');
  });

  it('refuses something that is not a zip', () => {
    expect(
      fails(() => parseUpload('a.zip', bytes('not a zip'))).message,
    ).toContain('повреждён');
  });

  it('refuses an archive with too many entries (413)', () => {
    const many: Record<string, Uint8Array> = {};

    for (let i = 0; i < 301; i += 1) many[`f${i}.txt`] = bytes('x');

    expect(fails(() => parseUpload('a.zip', zipSync(many))).status).toBe(413);
  });

  it('refuses an archive that would unpack to too much (zip bomb)', () => {
    const big = new Uint8Array(9 * 1024 * 1024);

    expect(
      fails(() => parseUpload('a.zip', zipSync({ 'Skills.csv': big }))).status,
    ).toBe(413);
  });

  it('refuses a PDF by its name and by its first bytes', () => {
    expect(fails(() => parseUpload('cv.pdf', bytes('x'))).status).toBe(415);
    expect(
      fails(() => parseUpload('cv.txt', bytes('%PDF-1.7 ...'))).message,
    ).toContain('PDF');
  });

  it('refuses an empty file, a too big file, a foreign csv and an unknown type', () => {
    expect(fails(() => parseUpload('a.txt', new Uint8Array(0))).message).toBe(
      'Файл пустой.',
    );
    expect(
      fails(() => parseUpload('a.txt', new Uint8Array(10 * 1024 * 1024 + 1)))
        .status,
    ).toBe(413);
    expect(fails(() => parseUpload('contacts.csv', bytes('a\n1'))).status).toBe(
      415,
    );
    expect(fails(() => parseUpload('photo.png', bytes('x'))).status).toBe(415);
  });

  it('uses only the file name, never a path from the archive or the request', () => {
    const parsed = parseUpload('../../etc/cv.txt', bytes('x'));

    expect(parsed.docs[0].name).toBe('cv.txt');
  });
});
