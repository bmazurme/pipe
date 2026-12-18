import { Button, Card, Label, Text } from '@gravity-ui/uikit';

import styles from './PromoPage.module.css';

// Landing pages that ship with bridge itself (backend: promo/sites/…). At start bridge puts them into the landing volume and Caddy serves each on its own
// host — unlike the zip releases below they change with a release of bridge, so there is nothing to upload or switch here, only the way to open them.
const SITES = [
  {
    url: 'https://home-lab.ntlstl.dev',
    host: 'home-lab.ntlstl.dev',
    title: 'Лендинг home-lab',
    text: 'Стойка 10″ для домашнего кластера. Страница лежит в репозитории bridge (promo/sites/home-lab), при запуске bridge кладётся в том лендингов, а отдаёт её Caddy на отдельном адресе; обновляется вместе с релизом bridge, не через zip.',
  },
];

export function OtherLandings() {
  return (
    <>
      {SITES.map((site) => (
        <Card key={site.url} view="outlined" className={styles.card}>
          <div className={styles.head}>
            <Text variant="subheader-2">{site.title}</Text>
            <Label theme="success" size="s">
              в релизе bridge
            </Label>
          </div>
          <Text variant="body-1" color="secondary">
            {site.text}
          </Text>
          <div className={styles.actions}>
            <Button
              view="outlined"
              size="m"
              href={site.url}
              target="_blank"
              rel="noreferrer"
            >
              Открыть {site.host}
            </Button>
          </div>
        </Card>
      ))}
    </>
  );
}
