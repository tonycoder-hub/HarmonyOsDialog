import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDialogShowHideRace,
  createDialogSession,
  deferred
} from './dialog-show-hide-race.mjs';

describe('dialog show/hide race queue', () => {
  /** @type {ReturnType<typeof createDialogShowHideRace>} */
  let race;

  beforeEach(() => {
    race = createDialogShowHideRace();
  });

  it('queues pending-close when hide arrives before show registers (#65 LoadingId)', () => {
    const show = race.beginShow('loading');
    const hide = race.requestHide('loading');
    assert.equal(hide.action, 'queue');
    assert.equal(race.status('loading'), 'pending-close');
    assert.equal(race.shouldOpen(show.key), false);
    assert.equal(race.status('loading'), null);
  });

  it('cancels a not-yet-shown dialog after the async window gap (#65)', async () => {
    const session = createDialogSession();
    const gate = deferred();
    const shown = session.loading({ id: 'loading' }, gate.promise);
    const hide = session.closeLoading('loading');
    assert.equal(hide.action, 'queue');
    gate.resolve();
    const result = await shown;
    assert.equal(result.cancelled, true);
    assert.equal(result.opened, false);
    assert.equal(session.isOpen('loading'), false);
    assert.equal(session.openCount(), 0);
  });

  it('queues pending-close for anonymous showDialogParams then hide (#56)', () => {
    const show = race.beginShow();
    const hide = race.requestHide();
    assert.equal(hide.action, 'queue');
    assert.equal(hide.key, show.key);
    assert.equal(race.shouldOpen(show.key), false);
  });

  it('does not leave a dialog open when hide is called immediately (#56)', async () => {
    const session = createDialogSession();
    const gate = deferred();
    const shown = session.showDialogParams(gate.promise);
    const hide = session.hide();
    assert.equal(hide.action, 'queue');
    gate.resolve();
    const result = await shown;
    assert.equal(result.opened, false);
    assert.equal(session.openCount(), 0);
  });

  it('closes immediately when hide arrives after the dialog is shown', () => {
    const show = race.beginShow('loading');
    assert.equal(race.shouldOpen(show.key), true);
    assert.equal(race.markShown(show.key).action, 'keep');
    const hide = race.requestHide('loading');
    assert.equal(hide.action, 'close');
    assert.equal(race.status('loading'), null);
  });

  it('closes an already-opened session dialog', async () => {
    const session = createDialogSession();
    const result = await session.loading({ id: 'loading' }, 0);
    assert.equal(result.opened, true);
    assert.equal(session.isOpen('loading'), true);
    const hide = session.closeLoading('loading');
    assert.equal(hide.action, 'close');
    assert.equal(session.isOpen('loading'), false);
  });

  it('does not poison the next show when hide runs with nothing in-flight', async () => {
    const session = createDialogSession();
    assert.equal(session.closeLoading('loading').action, 'none');
    const result = await session.loading({ id: 'loading' }, 0);
    assert.equal(result.opened, true);
    assert.equal(session.isOpen('loading'), true);
  });

  it('hide() without id cancels the latest pending show (DialogEx.hide path)', async () => {
    const session = createDialogSession();
    const gate = deferred();
    const shown = session.loading({ id: 'loading' }, gate.promise);
    const hide = session.hide();
    assert.equal(hide.action, 'queue');
    gate.resolve();
    await shown;
    assert.equal(session.openCount(), 0);
  });

  it('closeLoading only targets the matching id', async () => {
    const session = createDialogSession();
    const a = deferred();
    const b = deferred();
    const showA = session.loading({ id: 'a' }, a.promise);
    const showB = session.loading({ id: 'b' }, b.promise);
    session.closeLoading('a');
    a.resolve();
    b.resolve();
    await showA;
    await showB;
    assert.equal(session.isOpen('a'), false);
    assert.equal(session.isOpen('b'), true);
  });

  it('applies a pending-close that arrives after shouldOpen but before markShown', () => {
    const show = race.beginShow('late');
    assert.equal(race.shouldOpen(show.key), true);
    const hide = race.requestHide('late');
    assert.equal(hide.action, 'queue');
    assert.equal(race.markShown(show.key).action, 'close');
    assert.equal(race.status('late'), null);
  });

  it('hideAll queues in-flight shows and closes already shown ones', () => {
    const pending = race.beginShow('pending');
    const shown = race.beginShow('shown');
    race.shouldOpen(shown.key);
    race.markShown(shown.key);
    const result = race.requestHideAll();
    assert.deepEqual(result.keys, ['shown']);
    assert.equal(race.shouldOpen(pending.key), false);
    assert.equal(race.status('pending'), null);
    assert.equal(race.status('shown'), null);
  });
});
