import { fill, S } from './strings';
import { type Kind, KINDS, sendFeedback } from './telemetry';

const MAX = 2000;
/** Kept when the sheet is closed halfway, such as by a match that starts. */
const draft = { kind: 'problem' as Kind, message: '', email: '' };

interface Hooks {
  sound: () => void;
  /** How the game is running and what is on, sent along to help make sense of it. */
  state: () => Record<string, string | number | boolean>;
  /** It has been sent, or another one is being written. */
  sent: (yes: boolean) => void;
}

/** Where players write to whoever makes the game. */
export function feedbackUi(on: Hooks) {
  const root = document.createElement('div');
  root.className = 'feedback';
  // Typing is not playing: no key reaches the match, but for the one that closes this and the performance panel's.
  for (const t of ['keydown', 'keyup'] as const)
    root.addEventListener(t, e => {
      const field = (e.target as HTMLElement).matches('textarea, input[type=email]');
      if (field && e.code !== 'Escape' && e.code !== 'F3') e.stopPropagation();
    });

  const write = () => {
    root.innerHTML = `<form novalidate>
      <fieldset><legend class="unseen">${S.fbKind}</legend><div class="seg">${KINDS.map(
        k =>
          `<label><input type="radio" name="kind" value="${k}" ${k === draft.kind ? 'checked' : ''}><span data-name="${S.fbKinds[k]}">${S.fbKinds[k]}</span></label>`,
      ).join('')}</div></fieldset>
      <label class="words"><span id="fbAsk"></span><textarea name="message" maxlength="${MAX}" aria-describedby="fbBad"></textarea></label>
      <label class="words"><span>${S.fbEmail}<small>${S.fbEmailNote}</small></span><input type="email" name="email" maxlength="200" autocomplete="email" spellcheck="false" aria-describedby="fbBad"></label>
      <p class="about">${S.fbAbout}</p>
      <p class="problem" id="fbBad" role="alert"></p>
      <button class="btn main" type="submit"><i></i><span>${S.fbSend}</span></button></form>`;
    const form = root.querySelector('form')!,
      message = form.querySelector('textarea')!,
      email = form.querySelector<HTMLInputElement>('[type=email]')!,
      send = form.querySelector<HTMLButtonElement>('.main')!,
      bad = form.querySelector('.problem')!,
      ask = form.querySelector('#fbAsk')!;
    message.value = draft.message;
    email.value = draft.email;
    const paint = () => (ask.textContent = S.fbAsks[draft.kind]);
    paint();
    const wrong = (field: HTMLElement, why: string) => {
      bad.textContent = why;
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    };
    const fine = () => {
      bad.textContent = '';
      for (const f of [message, email]) f.removeAttribute('aria-invalid');
    };
    form.addEventListener('input', () => {
      draft.message = message.value;
      draft.email = email.value;
      fine();
    });
    form.addEventListener('change', e => {
      const i = e.target as HTMLInputElement;
      if (i.name !== 'kind') return;
      draft.kind = i.value as Kind;
      on.sound();
      paint();
    });
    const go = async () => {
      if (form.inert) return;
      fine();
      const text = message.value.trim(),
        to = email.value.trim();
      if (!text) return wrong(message, S.fbEmpty);
      if (to && !email.validity.valid) return wrong(email, S.fbBadEmail);
      form.inert = true;
      send.classList.add('busy', 'wait');
      send.querySelector('span')!.textContent = S.fbSending;
      const ok = await sendFeedback(text, to, draft.kind, on.state()).then(
        () => true,
        () => false,
      );
      if (ok) draft.message = '';
      // Closed meanwhile. What didn't get through is still there when it is opened again.
      if (!root.isConnected) return;
      if (ok) return thanks(to);
      form.inert = false;
      send.classList.remove('busy', 'wait');
      send.querySelector('span')!.textContent = S.tryAgain;
      bad.textContent = S.fbFailed;
      send.focus();
    };
    // On the button, not the form: some game portals block forms. Pressing Enter in a form also clicks this.
    send.addEventListener('click', e => {
      e.preventDefault();
      on.sound();
      void go();
    });
    return message;
  };
  const thanks = (to: string) => {
    root.innerHTML = `<div class="thanks" role="status" tabindex="-1"><h3>${S.fbThanks}</h3><p></p><button class="btn" type="button">${S.fbMore}</button></div>`;
    root.querySelector('p')!.textContent = to ? fill(S.fbReply, { email: to }) : S.fbRead;
    root.querySelector('button')!.addEventListener('click', () => {
      on.sound();
      on.sent(false);
      write().focus();
    });
    root.querySelector<HTMLElement>('.thanks')!.focus();
    on.sent(true);
  };
  write();
  return root;
}
