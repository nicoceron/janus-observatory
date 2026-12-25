/** What the visitor has chosen, straight from the address bar. */
export function currentChoices() {
  return new URLSearchParams(window.location.search);
}

/**
 * Keep the explorers' choices in the address, where they can be shared and reloaded.
 *
 * Next.js passes the new address on to `useSearchParams` without asking the server for the page
 * again, so a choice shows at once. Start from the address bar and never from the last render: a
 * quick second choice can come before the first one is drawn.
 */
export function replaceParams(updates: Record<string, string | undefined>) {
  const next = currentChoices();
  for (const [name, value] of Object.entries(updates)) {
    if (value) next.set(name, value);
    else next.delete(name);
  }
  const search = next.toString();
  window.history.replaceState(null, '', search ? `?${search}` : window.location.pathname);
}
