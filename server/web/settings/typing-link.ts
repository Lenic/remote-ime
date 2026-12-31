// 远程打字的网页和服务端的连接：先看登录了没有，再开 WebSocket，断了每秒重连一次。

import type { TypingRequest, TypingState } from '../../src/net/api-types.ts';

import { useCallback, useEffect, useRef, useState } from 'react';

import * as api from './api.ts';

const RETRY_MS = 1000;

export interface TypingLink {
  /** 最近一次收到的；没连上时是 null */
  state: TypingState | null;
  needLogin: boolean;
  /** 连不上时的原因 */
  error: string;
  /** 没连上时什么都不做 */
  send: (m: TypingRequest) => void;
  /** 马上（重新）连，登录以后用 */
  connect: () => Promise<void>;
}

export function useTypingLink(): TypingLink {
  const [state, setState] = useState<TypingState | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState('');
  const socket = useRef<WebSocket | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 每次重连、关掉都加一：晚到的旧连接的事件不管 */
  const round = useRef(0);

  const connect = useCallback(async () => {
    const mine = ++round.current;
    clearTimeout(timer.current);
    socket.current?.close();
    socket.current = null;
    const again = (why: string) => {
      if (mine !== round.current) return;
      socket.current = null;
      setState(null);
      setError(why);
      timer.current = setTimeout(() => void connect(), RETRY_MS);
    };
    try {
      // WebSocket 连不上时浏览器不说原因，所以先用普通的请求看登录了没有
      await api.ping(AbortSignal.timeout(5000));
    } catch (err) {
      if (mine !== round.current) return;
      if (err instanceof api.ApiError && err.status === 401) {
        setState(null);
        return setNeedLogin(true);
      }
      return again(api.messageOf(err));
    }
    if (mine !== round.current) return;
    setNeedLogin(false);
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/typing`);
    socket.current = ws;
    ws.onmessage = (e) => {
      if (mine !== round.current) return;
      setState(JSON.parse(String(e.data)) as TypingState);
      setError('');
    };
    ws.onclose = () => again('和服务端的连接断了，正在重连');
  }, []);

  useEffect(() => {
    void connect();
    return () => {
      round.current++;
      clearTimeout(timer.current);
      socket.current?.close();
    };
  }, [connect]);

  const send = useCallback((m: TypingRequest) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(m));
  }, []);

  return { state, needLogin, error, send, connect };
}
