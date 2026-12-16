import { promises as dns } from 'node:dns';

const TIMEOUT_MS = 4000;

export type TxtReader = (
  name: string,
  nameservers: string[],
) => Promise<string[] | null>;

// The TXT record straight from the zone's own name servers, not through a caching resolver (a cached «no» would hide a flip for minutes).
// null = nobody answered; that is «no verdict», the caller keeps its state. An empty list is an answer: «there is no such record».
export const readTxtAuthoritative: TxtReader = async (name, nameservers) => {
  for (const nameserver of nameservers) {
    let addresses: string[];

    try {
      addresses = await dns.resolve4(nameserver);
    } catch {
      continue;
    }

    try {
      const resolver = new dns.Resolver({ timeout: TIMEOUT_MS, tries: 1 });

      resolver.setServers(addresses);

      const records = await resolver.resolveTxt(name);

      return records.map((chunks) => chunks.join(''));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;

      if (code === 'ENODATA' || code === 'ENOTFOUND') return [];
    }
  }

  return null;
};
