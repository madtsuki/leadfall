import { MAX_CHAT } from './net/protocol';
import { S } from './strings';

/** Lines kept, and how long a new one shows while the chat is closed, in milliseconds. */
const KEPT = 5,
  SHOWN = 9000;

interface Hooks {
  /** False if it couldn't be sent, and then it stays to be tried again. */
  send: (text: string) => boolean;
  /** The keyboard belongs to the chat now, or to the match again. `escaped`: with Esc, which also frees the mouse. */
  opened: () => void;
  closed: (escaped: boolean) => void;
}

/** Text chat during a match: recent lines over the picture, and a place to type while it is open. */
export class Chat {
  open = false;
  private log: HTMLElement;
  private input: HTMLInputElement;
  private sent = '';

  constructor(
    private root: HTMLElement,
    private on: Hooks,
  ) {
    root.innerHTML = `<div class="log" role="log"></div><input type="text" maxlength="${MAX_CHAT}" autocomplete="off" spellcheck="false" enterkeyhint="send" aria-label="${S.chatLabel}" placeholder="${S.chatLabel}" hidden>`;
    this.log = root.querySelector('.log')!;
    this.input = root.querySelector('input')!;
    this.input.addEventListener('keydown', e => {
      // Typing is not playing: no key reaches the match, except the one for the performance panel.
      if (e.code !== 'F3') e.stopPropagation();
      if (e.code === 'Tab') e.preventDefault();
      // Enter can also be choosing a word, in languages typed that way, or still be held from opening this.
      if (e.isComposing || e.repeat) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.escape();
      }
    });
    this.input.addEventListener('blur', () => this.close());
  }

  show() {
    if (this.open) return;
    this.open = true;
    this.root.classList.add('open');
    this.input.hidden = false;
    this.trim();
    this.on.opened();
    this.input.focus();
  }
  /** What was being typed is kept for next time. */
  close(escaped = false) {
    if (!this.open) return;
    this.open = false;
    this.root.classList.remove('open');
    this.input.blur();
    this.input.hidden = true;
    this.on.closed(escaped);
  }
  escape() {
    this.input.value = '';
    this.close(true);
  }
  private submit() {
    const text = this.input.value.trim();
    if (text && !this.on.send(text)) return this.note(S.chatLost);
    this.sent = text;
    this.input.value = '';
    this.close();
  }
  /** The server turned the last one down for coming too soon: it goes back to be sent again. */
  slow() {
    this.input.value ||= this.sent;
    this.note(S.chatSlow);
  }

  /** `seat` is whose color the name has, which changes with the light. */
  say(seat: number, name: string, color: string, text: string) {
    const b = document.createElement('b');
    b.textContent = name;
    b.style.color = color;
    b.dataset.seat = String(seat);
    this.add('', b, ` ${text}`);
  }
  paint(colors: string[]) {
    for (const b of this.log.querySelectorAll('b')) b.style.color = colors[Number(b.dataset.seat)] ?? '';
  }
  /** Said by the game, and only once however often it comes up. */
  note(text: string) {
    for (const p of this.log.querySelectorAll('.note')) p.remove();
    this.add('note', text);
  }
  private add(cls: string, ...parts: (Node | string)[]) {
    const p = document.createElement('p');
    p.className = cls;
    p.append(...parts);
    this.log.append(p);
    this.trim();
    setTimeout(() => p.classList.add('old'), SHOWN);
  }
  /** Drops the oldest lines, so that on a small window none is cut in half. */
  private trim() {
    const { log } = this;
    while (log.children.length > KEPT || (log.children.length > 1 && log.scrollHeight > log.clientHeight + 1))
      log.firstChild!.remove();
  }
  /** For a new match. */
  clear() {
    this.close();
    this.input.value = this.sent = '';
    this.log.replaceChildren();
  }
}
