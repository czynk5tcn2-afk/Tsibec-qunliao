// This controller owns only a window, never application data or subscriptions.
export function createGameWindowController({ request, mount, change, restore }) {
  let current = null;
  let pending = null;
  let disposed = false;
  let cleanup = () => {};
  return {
    get window() { return current; },
    open() {
      if (disposed) return Promise.reject(new Error('页面已经关闭'));
      if (current && !current.closed) { current.focus(); return Promise.resolve(current); }
      if (pending) return pending;
      // request must run synchronously in the originating click's user activation.
      let requested;
      try { requested = request(); } catch (error) { return Promise.reject(error); }
      pending = Promise.resolve(requested).then(win => {
        if (disposed) { win.close(); return null; }
        current = win;
        let unmount = () => {};
        const onClose = () => {
          if (current !== win) return;
          win.removeEventListener('pagehide', onClose);
          unmount();
          current = null;
          change(null);
          restore();
        };
        cleanup = onClose;
        try {
          unmount = mount(win) || (() => {});
          win.addEventListener('pagehide', onClose);
          change(win);
        } catch (error) {
          onClose();
          win.close();
          throw error;
        }
        return win;
      }).finally(() => { pending = null; });
      return pending;
    },
    close() {
      const win = current;
      cleanup();
      if (win && !win.closed) win.close();
    },
    dispose() { disposed = true; this.close(); },
  };
}

export function createSendGate() {
  let locked = false;
  return {
    enter() { if (locked) return false; locked = true; return true; },
    leave() { locked = false; },
  };
}

export function insertMention(text, handle, start = text.length, end = start) {
  return { text: text.slice(0, start) + '@' + handle + ' ' + text.slice(end), caret: start + handle.length + 2 };
}

export function gameSender(message, agents) {
  return message.role === 'user' ? '你'
    : message.senderHandle || agents.find(a => a.id === message.agentId)?.handle || message.senderName || '系统';
}

export function gameSendHint(group, live, channel) {
  if (live.running) return '正在讨论中：消息作为插话，@ 指定后续成员';
  if (group.freeTalk?.enabled) return '自由讨论已开启：发送后参与成员将自主发言';
  return `未 @ 时由 ${channel || '当前通道'} 回答`;
}
