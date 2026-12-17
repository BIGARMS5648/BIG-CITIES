import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from '../content/i18n';
import { DEFAULT_KEYS } from '../settings/settings';
import { actionFor, bindingOf, decideKey, escapeTarget, findConflict, isTypingTarget, keyCaps, keyLabel, rebind } from './keys';

const press = (code: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({ code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

beforeEach(() => setLocale('en'));

describe('bindingOf', () => {
  test('plain keys and modifier order', () => {
    expect(bindingOf(press('KeyR'))).toBe('KeyR');
    expect(bindingOf(press('KeyZ', { ctrlKey: true }))).toBe('Ctrl+KeyZ');
    expect(bindingOf(press('KeyZ', { shiftKey: true, ctrlKey: true }))).toBe('Ctrl+Shift+KeyZ');
    expect(bindingOf(press('Digit3', { altKey: true, shiftKey: true }))).toBe('Shift+Alt+Digit3');
  });
  test('Cmd counts as Ctrl', () => expect(bindingOf(press('KeyY', { metaKey: true }))).toBe('Ctrl+KeyY'));
  test('a lone modifier is no binding', () => {
    for (const c of ['ControlLeft', 'ShiftRight', 'AltLeft', 'MetaLeft', 'CapsLock', '']) expect(bindingOf(press(c))).toBeNull();
  });
});

describe('actionFor', () => {
  test('every default shortcut maps to its action', () => {
    expect(actionFor('Space', DEFAULT_KEYS)).toBe('pause');
    expect(actionFor('Digit1', DEFAULT_KEYS)).toBe('speed1');
    expect(actionFor('Digit2', DEFAULT_KEYS)).toBe('speed2');
    expect(actionFor('Digit3', DEFAULT_KEYS)).toBe('speed3');
    expect(actionFor('KeyR', DEFAULT_KEYS)).toBe('rotate');
    expect(actionFor('KeyB', DEFAULT_KEYS)).toBe('bulldoze');
    expect(actionFor('Escape', DEFAULT_KEYS)).toBe('cancel');
    expect(actionFor('Ctrl+KeyZ', DEFAULT_KEYS)).toBe('undo');
    expect(actionFor('Ctrl+KeyY', DEFAULT_KEYS)).toBe('redo');
    expect(actionFor('Ctrl+Shift+KeyZ', DEFAULT_KEYS)).toBe('redoAlt');
    expect(actionFor('F5', DEFAULT_KEYS)).toBe('quickSave');
    expect(actionFor('KeyI', DEFAULT_KEYS)).toBe('infoViews');
  });
  test('modifiers matter and unbound keys give null', () => {
    expect(actionFor('Shift+KeyR', DEFAULT_KEYS)).toBeNull();
    expect(actionFor('KeyZ', DEFAULT_KEYS)).toBeNull();
    expect(actionFor(null, DEFAULT_KEYS)).toBeNull();
  });
  test('follows a changed map', () => expect(actionFor('KeyP', { ...DEFAULT_KEYS, pause: 'KeyP' })).toBe('pause'));
});

describe('conflicts and rebinding', () => {
  test('a free key has no conflict and is simply taken', () => {
    expect(findConflict(DEFAULT_KEYS, 'pause', 'KeyP')).toBeNull();
    expect(rebind(DEFAULT_KEYS, 'pause', 'KeyP')).toEqual({ ...DEFAULT_KEYS, pause: 'KeyP' });
  });
  test('re-pressing the own key is no conflict', () => expect(findConflict(DEFAULT_KEYS, 'rotate', 'KeyR')).toBeNull());
  test('a key held by another action is a conflict, and rebinding swaps the two', () => {
    expect(findConflict(DEFAULT_KEYS, 'rotate', 'KeyB')).toEqual({ kind: 'action', action: 'bulldoze' });
    const next = rebind(DEFAULT_KEYS, 'rotate', 'KeyB');
    expect(next.rotate).toBe('KeyB');
    expect(next.bulldoze).toBe('KeyR');
  });
  test('camera keys are reserved and cannot be taken', () => {
    expect(findConflict(DEFAULT_KEYS, 'rotate', 'KeyQ')).toEqual({ kind: 'camera', camera: 'turn' });
    expect(rebind(DEFAULT_KEYS, 'rotate', 'KeyW')).toEqual(DEFAULT_KEYS);
  });
  test('rebinding does not change the input map', () => {
    const before = { ...DEFAULT_KEYS };
    rebind(DEFAULT_KEYS, 'rotate', 'KeyB');
    expect(DEFAULT_KEYS).toEqual(before);
  });
});

describe('typing guard', () => {
  const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra }) as unknown as EventTarget;
  test('text fields and editable content swallow shortcuts', () => {
    expect(isTypingTarget(el('INPUT'))).toBe(true);
    expect(isTypingTarget(el('INPUT', { type: 'text' }))).toBe(true);
    expect(isTypingTarget(el('INPUT', { type: 'number' }))).toBe(true);
    expect(isTypingTarget(el('TEXTAREA'))).toBe(true);
    expect(isTypingTarget(el('SELECT'))).toBe(true);
    expect(isTypingTarget(el('DIV', { isContentEditable: true }))).toBe(true);
  });
  test('buttons, switches and the page do not', () => {
    expect(isTypingTarget(el('BUTTON'))).toBe(false);
    expect(isTypingTarget(el('INPUT', { type: 'checkbox' }))).toBe(false);
    expect(isTypingTarget(el('DIV'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('Esc order', () => {
  const all = { tooltipOpen: true, modalOpen: true, dockOpen: true, toolActive: true };
  test('closes the top-most thing first', () => {
    expect(escapeTarget(all)).toBe('tooltip');
    expect(escapeTarget({ ...all, tooltipOpen: false })).toBe('modal');
    expect(escapeTarget({ ...all, tooltipOpen: false, modalOpen: false })).toBe('dock');
    expect(escapeTarget({ tooltipOpen: false, modalOpen: false, dockOpen: false, toolActive: true })).toBe('tool');
  });
  test('opens the pause menu when nothing is open', () => {
    expect(escapeTarget({ tooltipOpen: false, modalOpen: false, dockOpen: false, toolActive: false })).toBe('pause');
  });
});

describe('labels', () => {
  test('keycaps read like a keyboard', () => {
    expect(keyCaps('Ctrl+Shift+KeyZ')).toEqual(['Ctrl', 'Shift', 'Z']);
    expect(keyLabel('Digit1')).toBe('1');
    expect(keyLabel('Escape')).toBe('Esc');
    expect(keyLabel('F5')).toBe('F5');
    expect(keyLabel('Space')).toBe('Space');
    setLocale('ko');
    expect(keyLabel('Space')).toBe('스페이스');
  });
});

describe('decideKey: browser defaults during play', () => {
  const ctx = (o: Partial<Parameters<typeof decideKey>[2]> = {}) => ({ playing: true, typing: false, dialogOpen: false, onDialogControl: false, repeat: false, ...o });
  test('a bound key runs and is swallowed', () => {
    expect(decideKey('F5', DEFAULT_KEYS, ctx())).toEqual({ run: 'quickSave', preventDefault: true });
    expect(decideKey('Space', DEFAULT_KEYS, ctx())).toEqual({ run: 'pause', preventDefault: true });
  });
  test('F5 is swallowed but does not save while a dialog is open, while typing, or when held', () => {
    expect(decideKey('F5', DEFAULT_KEYS, ctx({ dialogOpen: true }))).toEqual({ run: null, preventDefault: true });
    expect(decideKey('F5', DEFAULT_KEYS, ctx({ dialogOpen: true, onDialogControl: true }))).toEqual({ run: null, preventDefault: true });
    expect(decideKey('F5', DEFAULT_KEYS, ctx({ typing: true }))).toEqual({ run: null, preventDefault: true });
    expect(decideKey('F5', DEFAULT_KEYS, ctx({ repeat: true }))).toEqual({ run: null, preventDefault: true });
  });
  test('reload keys are swallowed even when F5 is rebound away', () => {
    const keys = { ...DEFAULT_KEYS, quickSave: 'F9' };
    for (const b of ['F5', 'Ctrl+F5', 'Shift+F5', 'Ctrl+KeyR', 'Ctrl+Shift+KeyR']) {
      expect(decideKey(b, keys, ctx()).preventDefault).toBe(true);
      expect(decideKey(b, keys, ctx({ typing: true })).preventDefault).toBe(true);
    }
  });
  test('typing keys keep their editing default in a text field', () => {
    for (const b of ['KeyB', 'Digit1', 'Space', 'Backspace', 'Ctrl+KeyZ', 'KeyR']) expect(decideKey(b, DEFAULT_KEYS, ctx({ typing: true }))).toEqual({ run: null, preventDefault: false });
  });
  test('Space and Enter on a dialog control keep activating it', () => {
    expect(decideKey('Space', DEFAULT_KEYS, ctx({ dialogOpen: true, onDialogControl: true }))).toEqual({ run: null, preventDefault: false });
    expect(decideKey('Space', DEFAULT_KEYS, ctx({ dialogOpen: true }))).toEqual({ run: null, preventDefault: true });
  });
  test('only cancel runs with a dialog open; nothing outside play', () => {
    expect(decideKey('Escape', DEFAULT_KEYS, ctx({ dialogOpen: true })).run).toBe('cancel');
    expect(decideKey('KeyB', DEFAULT_KEYS, ctx({ dialogOpen: true })).run).toBeNull();
    expect(decideKey('F5', DEFAULT_KEYS, ctx({ playing: false }))).toEqual({ run: null, preventDefault: false });
    expect(decideKey('KeyQ', DEFAULT_KEYS, ctx())).toEqual({ run: null, preventDefault: false });
  });
});
