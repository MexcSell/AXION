import { useCallback, useEffect, useState } from 'react';
import type { ChatModelRouteDto, ChatUsageDto } from '@contracts';
import { api } from './client';
import { plainError } from '@/lib/plainError';

/**
 * The chat model route (owner 2026-11-25), Settings › AI Chat: which cloud models answer the GM and agent chats, in order.
 * GET /chat-model (everyone), PUT /chat-model (administrators), GET /chat-model/usage (administrators).
 */
export function useChatModelRoute() {
  const [n, setN] = useState(0);
  const [st, setSt] = useState<{ data: ChatModelRouteDto | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    api<ChatModelRouteDto>('GET', '/chat-model').then((d) => { if (live) setSt({ data: d, error: null }); })
      .catch((e) => { if (live) setSt((x) => ({ data: x.data, error: plainError(e) })); });
    return () => { live = false; };
  }, [n]);
  const save = async (models: string[] | null) => {
    const d = await api<ChatModelRouteDto>('PUT', '/chat-model', { models });
    setSt({ data: d, error: null });
    return d;
  };
  return { ...st, save, refresh: useCallback(() => setN((x) => x + 1), []) };
}

export function useChatUsage(days: number, active: boolean) {
  // the state remembers which period it belongs to, so a period switch never shows the previous period's rows or error
  const [st, setSt] = useState<{ days: number; data: ChatUsageDto | null; error: string | null }>({ days, data: null, error: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    api<ChatUsageDto>('GET', `/chat-model/usage?days=${days}`).then((d) => { if (live) setSt({ days, data: d, error: null }); })
      .catch((e) => { if (live) setSt((x) => ({ days, data: x.days === days ? x.data : null, error: plainError(e) })); });
    return () => { live = false; };
  }, [days, active, n]);
  const same = st.days === days;
  return { data: same ? st.data : null, error: same ? st.error : null, refresh: useCallback(() => setN((x) => x + 1), []) };
}
