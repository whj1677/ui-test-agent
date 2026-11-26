import test from 'node:test';
import assert from 'node:assert/strict';
import { bindModalFocus } from '../web-v2/workflow.js';

function fixture(t) {
  const oldDocument = globalThis.document, oldLocation = globalThis.location;
  const listeners = new Set();
  const doc = { activeElement: null,
    addEventListener(name, handler) { if (name === 'keydown') listeners.add(handler); },
    removeEventListener(name, handler) { if (name === 'keydown') listeners.delete(handler); },
  };
  globalThis.document = doc; globalThis.location = { hash: '#/projects/p/cases' };
  t.after(() => { globalThis.document = oldDocument; globalThis.location = oldLocation; });
  const control = name => ({ name, disabled: false, hidden: false, isConnected: true,
    focus() { doc.activeElement = this; }, closest() { return null; }, getClientRects() { return [1]; },
  });
  const opener = control('background'); opener.focus();
  const close = control('close'), summary = control('summary'), person = control('person'), submit = control('submit');
  const elements = [close, summary, person, submit];
  const panel = { isConnected: true,
    contains(node) { return node === this || elements.includes(node); },
    querySelectorAll() { return elements.filter(node => !node.disabled); },
    setAttribute(name, value) { this[name] = value; }, focus() { doc.activeElement = this; },
  };
  const backdrop = { querySelector() { return panel; } };
  const key = (name, shiftKey = false) => {
    const event = { key: name, shiftKey, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
    };
    for (const listener of [...listeners]) listener(event);
    // Simulate the browser's normal tab movement between modal controls.
    if (name === 'Tab' && !event.prevented) {
      const enabled = elements.filter(node => !node.disabled);
      const index = enabled.indexOf(doc.activeElement);
      (enabled[index + (shiftKey ? -1 : 1)] || opener).focus();
    }
    return event;
  };
  return { doc, listeners, opener, panel, backdrop, elements, key };
}

test('opening enters the dialog and Tab and Shift+Tab cycle without reaching the background', t => {
  const f = fixture(t), binding = bindModalFocus(f.backdrop);
  assert.equal(f.doc.activeElement.name, 'close');
  f.key('Tab'); assert.equal(f.doc.activeElement.name, 'summary');
  f.key('Tab'); assert.equal(f.doc.activeElement.name, 'person');
  f.key('Tab'); assert.equal(f.doc.activeElement.name, 'submit');
  assert.equal(f.key('Tab').prevented, true); assert.equal(f.doc.activeElement.name, 'close');
  assert.equal(f.key('Tab', true).prevented, true); assert.equal(f.doc.activeElement.name, 'submit');
  // If focus moves outside the modal, the next Tab is brought back inside.
  f.opener.focus(); f.key('Tab'); assert.equal(f.doc.activeElement.name, 'close');
  binding.dispose(); assert.equal(f.doc.activeElement, f.opener); assert.equal(f.listeners.size, 0);
});

test('Escape respects a pending submission and focus stays in the modal when controls are disabled', t => {
  const f = fixture(t); let busy = true, closes = 0;
  const binding = bindModalFocus(f.backdrop, { isBusy: () => busy, onEscape: () => { closes++; } });
  f.elements.forEach(element => { element.disabled = true; });
  binding.ensureFocus(); assert.equal(f.doc.activeElement, f.panel);
  const tab = f.key('Tab'); assert.equal(tab.prevented, true); assert.equal(f.doc.activeElement, f.panel);
  const escape = f.key('Escape'); assert.equal(escape.prevented, true); assert.equal(closes, 0);
  busy = false; f.elements[0].disabled = false;
  f.key('Escape'); assert.equal(closes, 1);
  binding.dispose();
});

test('navigation and detached openers do not steal focus from the destination', t => {
  const f = fixture(t), binding = bindModalFocus(f.backdrop);
  globalThis.location.hash = '#/projects/other';
  const destination = { focus() { f.doc.activeElement = this; } }; destination.focus();
  binding.dispose(); assert.equal(f.doc.activeElement, destination); assert.equal(f.listeners.size, 0);
  const again = bindModalFocus(f.backdrop); f.opener.isConnected = false; destination.focus();
  again.dispose({ restoreFocus: false }); assert.equal(f.doc.activeElement, destination);
});

test('input method composition passes Escape through without dismissing or suppressing it', t => {
  const f = fixture(t); let closes = 0;
  const binding = bindModalFocus(f.backdrop, { onEscape: () => { closes++; } });
  for (const fields of [{ isComposing: true }, { keyCode: 229 }]) {
    const event = { key: 'Escape', ...fields, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
    };
    for (const listener of [...f.listeners]) listener(event);
    assert.equal(event.prevented, false); assert.equal(event.stopped, false); assert.equal(closes, 0);
  }
  f.key('Escape'); assert.equal(closes, 1); binding.dispose();
});

test('an explicit original opener survives a dialog handoff', t => {
  const f = fixture(t);
  const first = bindModalFocus(f.backdrop);
  first.dispose({ restoreFocus: false });
  const second = bindModalFocus(f.backdrop, { returnFocus: f.opener });
  second.dispose(); assert.equal(f.doc.activeElement, f.opener);
});
