import {
  NotAnonymizedError,
  compileAnonymizer,
  maskTerm,
} from './income-anonymize';

const dictionary = [
  { term: 'bmazurme', placeholder: 'ANON_1' },
  { term: 'ntlstl', placeholder: 'ANON_2' },
  { term: 'ntlstl.dev', placeholder: 'ANON_3' },
  { term: 'Богдан', placeholder: 'ANON_4' },
];

describe('income anonymizer', () => {
  const anon = compileAnonymizer(dictionary);

  it('replaces whole words in any case and any script, the longest term first', () => {
    expect(
      anon.toLlm(
        'Профиль BMAZURME, сайт ntlstl.dev, автор Богдан; ntlstl — бренд.',
      ),
    ).toBe('Профиль ANON_1, сайт ANON_3, автор ANON_4; ANON_2 — бренд.');
  });

  it('puts the real words back in a model answer, whatever case the model used', () => {
    expect(anon.fromLlm('anon_1 и ANON_3 подходят, ANON_4 решит')).toBe(
      'bmazurme и ntlstl.dev подходят, Богдан решит',
    );
  });

  it('refuses a text where a term is glued to another word instead of sending it half-anonymised', () => {
    const text = 'репозиторий github.com/bmazurme_tools и Богданов';

    expect(() => anon.toLlm(text)).toThrow(NotAnonymizedError);

    const checked = anon.preview(text);

    expect(checked.leaks).toEqual([maskTerm('bmazurme'), maskTerm('Богдан')]);
    expect(checked.text).toContain('bmazurme_tools');
  });

  it('does not take a placeholder that contains a term for a leak', () => {
    const tricky = compileAnonymizer([{ term: 'ANON', placeholder: 'ANON_X' }]);

    expect(tricky.toLlm('это ANON')).toBe('это ANON_X');
  });

  it('passes a text through unchanged with an empty dictionary', () => {
    const empty = compileAnonymizer([]);

    expect(empty.toLlm('что угодно')).toBe('что угодно');
    expect(empty.preview('что угодно')).toEqual({
      text: 'что угодно',
      replaced: 0,
      leaks: [],
    });
  });

  it('counts what it replaced', () => {
    expect(anon.preview('bmazurme bmazurme').replaced).toBe(2);
  });

  it('never repeats a leaked word in the error, only a mask', () => {
    try {
      anon.toLlm('bmazurme_x');
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(NotAnonymizedError);
      expect((error as Error).message).not.toContain('bmazurme');
      expect((error as Error).message).toContain('b…e (8)');
    }
  });
});
