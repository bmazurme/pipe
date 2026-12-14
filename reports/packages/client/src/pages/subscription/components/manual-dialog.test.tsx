import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';

import ManualDialog from './manual-dialog';

// The dialog moves focus into itself as it opens: typing before that would lose characters, so wait for it.
const renderDialog = async (onCreate: (form: unknown) => Promise<string | null>, onClose = vi.fn()) => {
  const view = render(
    <ThemeProvider theme="light">
      <ManualDialog open projects={['4000000001']} onClose={onClose} onCreate={onCreate as never} />
    </ThemeProvider>,
  );

  await screen.findByRole('dialog');
  await new Promise((resolve) => setTimeout(resolve, 50));

  return view;
};

const fill = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByText('Отслеживаемый репозиторий'));
  await user.click(await screen.findByRole('option', { name: '4000000001' }));
  await user.type(screen.getByLabelText('Заголовок'), 'Починить кран');
  await user.type(screen.getByLabelText('Описание'), 'Течёт на кухне');
};

describe('ManualDialog', () => {
  it('sends what was typed', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => null);
    await renderDialog(onCreate);

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Создать' }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ gitlabProjectId: '4000000001', title: 'Починить кран', description: 'Течёт на кухне' }));
  });

  it('keeps the text and says why when creating failed, so it can be corrected and sent again', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn<(form: unknown) => Promise<string | null>>().mockResolvedValueOnce('Сервер недоступен').mockResolvedValueOnce(null);
    await renderDialog(onCreate);

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Создать' }));

    expect(await screen.findByText(/Сервер недоступен/)).toBeInTheDocument();
    expect(screen.getByLabelText('Заголовок')).toHaveValue('Починить кран');
    expect(screen.getByLabelText('Описание')).toHaveValue('Течёт на кухне');

    await user.type(screen.getByLabelText('Заголовок'), ' на кухне');
    expect(screen.queryByText(/Сервер недоступен/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Создать|Повторить/ }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onCreate.mock.calls[1][0]).toEqual({ gitlabProjectId: '4000000001', title: 'Починить кран на кухне', description: 'Течёт на кухне' });
    // it worked this time: the form is empty for the next parcel
    await waitFor(() => expect(screen.getByLabelText('Заголовок')).toHaveValue(''));
  });

  it('keeps the text when the dialog is closed and opened again without sending', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => null);
    const { rerender } = await renderDialog(onCreate);

    await fill(user);
    rerender(
      <ThemeProvider theme="light">
        <ManualDialog open={false} projects={['4000000001']} onClose={vi.fn()} onCreate={onCreate} />
      </ThemeProvider>,
    );
    rerender(
      <ThemeProvider theme="light">
        <ManualDialog open projects={['4000000001']} onClose={vi.fn()} onCreate={onCreate} />
      </ThemeProvider>,
    );

    await waitFor(() => expect(screen.getByLabelText('Заголовок')).toHaveValue('Починить кран'));
    expect(screen.getByLabelText('Описание')).toHaveValue('Течёт на кухне');
  });
});
