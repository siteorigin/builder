import { describe, expect, it } from 'vitest';
import {
  addressPieces,
  fillNote,
  formDestinationNote,
  formMarkedOf,
  formName,
  formRoute,
  formSendNote,
  formSendOf,
  formsOf,
  nameRun,
  placeSend,
  practiceSentNote,
  publishedDestination,
  sendSettled,
  shortDestination,
  testDestination,
  untestedWhy,
  type FormMarked,
  type FormSend,
  type PreviewForm
} from '../../src/renderer/src/lib/form-practice';

const FORM: PreviewForm = {
  id: 'a-1-x',
  label: 'Send us a message',
  place: 'page',
  service: 'endpoint',
  destination: 'https://formspree.io/f/mknqwzrb',
  live: true
};

describe('forms in Preview, as the editor reads the preview bridge (issue #193)', () => {
  it('reads the listed forms, and nothing that is not one', () => {
    expect(formsOf([FORM])).toEqual([FORM]);
    expect(formsOf('forms')).toEqual([]);
    expect(formsOf([null, 3, { label: 'No id' }])).toEqual([]);
    // A form that does not send to an address of its own can never be tested live, whatever the page says.
    expect(formsOf([{ id: 'n', service: 'netlify', destination: 'https://elsewhere.test/', live: true }])).toEqual([
      { id: 'n', label: '', place: 'page', service: 'netlify', destination: '', live: false }
    ]);
    expect(formsOf([{ id: 'u', service: 'mystery', place: 'sidebar' }])).toEqual([
      { id: 'u', label: '', place: 'page', service: 'none', destination: '', live: false }
    ]);
    expect(formsOf([{ ...FORM, place: 'header' }])[0].place).toBe('header');
    expect(formsOf([{ ...FORM, place: 'footer' }])[0].place).toBe('footer');
    // An address too long to show whole is never offered for a live test.
    const long = `https://forms.test/f?sig=${'x'.repeat(2100)}`;
    expect(formsOf([{ ...FORM, destination: long }])[0]).toMatchObject({ destination: long.slice(0, 2000), live: false });
    expect(formsOf(Array.from({ length: 30 }, (_, i) => ({ ...FORM, id: `f${i}` })))).toHaveLength(20);
  });

  it('reads a send report, and refuses one it does not know', () => {
    expect(formSendOf({ id: 'a', kind: 'practice', result: 'success' })).toEqual({
      id: 'a',
      requestId: undefined,
      kind: 'practice',
      result: 'success',
      status: undefined,
      destination: undefined,
      redirected: undefined
    });
    expect(
      formSendOf({
        id: 'a',
        requestId: 'live-1',
        kind: 'live',
        result: 'sent',
        status: 202,
        destination: FORM.destination,
        redirected: 'https://inbox.test/'
      })
    ).toMatchObject({ requestId: 'live-1', status: 202, destination: FORM.destination, redirected: 'https://inbox.test/' });
    expect(formSendOf({ id: 'a', kind: 'live', result: 'unreadable', status: 'ok' })?.status).toBeUndefined();
    for (const status of [99, 600, 200.5, '200'])
      expect(formSendOf({ id: 'a', kind: 'live', result: 'unreadable', status })?.status).toBeUndefined();
    expect(formSendOf({ id: 'a', kind: 'visitor', result: 'success' })).toBeNull();
    expect(formSendOf({ id: 'a', kind: 'practice', result: 'delivered' })).toBeNull();
    // Reports that cannot happen: a practice that was refused, a live test that succeeded at practising, a send with
    // no service reply, a report about no form.
    expect(formSendOf({ id: 'a', kind: 'practice', result: 'refused', status: 422 })).toBeNull();
    expect(formSendOf({ id: 'a', kind: 'live', result: 'success' })).toBeNull();
    expect(formSendOf({ id: 'a', kind: 'live', result: 'sent' })).toBeNull();
    expect(formSendOf({ id: 'a', kind: 'live', result: 'sent', status: 'ok' })).toBeNull();
    expect(formSendOf({ id: 'a', kind: 'live', result: 'refused' })).toBeNull();
    expect(formSendOf({ kind: 'practice', result: 'success' })).toBeNull();
    expect(sendSettled({ id: 'a', kind: 'live', result: 'sending' })).toBe(false);
    expect(sendSettled({ id: 'a', kind: 'live', result: 'invalid' })).toBe(true);
  });

  it('names a form and says where it sends once published, before anything is sent', () => {
    expect(shortDestination('https://formspree.io/f/mknqwzrb')).toBe('formspree.io/f/mknqwzrb');
    expect(shortDestination('https://api.web3forms.com/')).toBe('api.web3forms.com');
    // The query can choose the inbox, so two such addresses read differently.
    expect(shortDestination('https://forms.test/submit?inbox=sales')).toBe('forms.test/submit?inbox=sales');
    expect(shortDestination('https://forms.test/?inbox=sales')).toBe('forms.test/?inbox=sales');
    expect(formName(FORM)).toBe('“Send us a message”');
    expect(formName({ ...FORM, label: '', place: 'footer' })).toBe('The form in the footer');
    expect(formName({ ...FORM, place: 'header' })).toBe('“Send us a message” in the header');
    expect(formDestinationNote(FORM)).toBe('On the published site, “Send us a message” sends to formspree.io/f/mknqwzrb.');
    expect(formDestinationNote({ ...FORM, label: '' })).toBe('On the published site, the form sends to formspree.io/f/mknqwzrb.');
    expect(formDestinationNote({ ...FORM, service: 'netlify', destination: '', live: false })).toBe(
      '“Send us a message” sends to Netlify Forms once the site is deployed on Netlify. Test delivery there.'
    );
    expect(formDestinationNote({ ...FORM, service: 'none', destination: '', live: false })).toBe(
      '“Send us a message” is not connected to a form service yet. Choose one in its settings.'
    );
  });

  it('says what a practice send did, and that nothing was sent', () => {
    expect(formSendNote({ id: FORM.id, kind: 'practice', result: 'sending' }, FORM)).toBe(
      'The form is answering in the page. Nothing is being sent.'
    );
    expect(formSendNote({ id: FORM.id, kind: 'practice', result: 'success' }, FORM)).toBe(
      'The form showed its success message. Nothing was sent.'
    );
    expect(formSendNote({ id: FORM.id, kind: 'practice', result: 'error' }, FORM)).toBe(
      'The form showed its error message. Nothing was sent.'
    );
    // On a page with several forms, the report says which one it was.
    expect(formSendNote({ id: FORM.id, kind: 'practice', result: 'success' }, FORM, '“Send us a message”')).toBe(
      '“Send us a message” showed its success message. Nothing was sent.'
    );
  });

  it('says what a live test did, with what the service answered', () => {
    const live = { id: FORM.id, kind: 'live' as const, destination: FORM.destination };
    expect(formSendNote({ ...live, result: 'sending' })).toBe('One message, on its way to formspree.io/f/mknqwzrb…');
    expect(formSendNote({ ...live, result: 'sent', status: 200 })).toBe(
      'Sent to formspree.io/f/mknqwzrb. Check the service to see the message arrived.'
    );
    expect(formSendNote({ ...live, result: 'refused', status: 422 })).toBe(
      'Sent to formspree.io/f/mknqwzrb, but the service refused it (status 422). Check the form’s settings with the service.'
    );
    expect(formSendNote({ ...live, result: 'sent', status: 200, redirected: 'https://inbox.test/m/1' })).toBe(
      'Sent to formspree.io/f/mknqwzrb, which passed it on to inbox.test/m/1. Check the service to see the message arrived.'
    );
    expect(formSendNote({ ...live, result: 'unreadable' })).toBe(
      'The real test to formspree.io/f/mknqwzrb got no reply the editor could read. The message may still have arrived: check the service before you test again.'
    );
    expect(formSendNote({ id: FORM.id, kind: 'live', result: 'invalid' })).toBe(
      'Nothing was sent: the form has answers missing or not valid. Correct them and test again.'
    );
    expect(formSendNote({ id: FORM.id, kind: 'live', result: 'unavailable' })).toBe(
      'Nothing was sent: the form or its settings changed. Check them and test again.'
    );
    expect(formSendNote({ id: FORM.id, kind: 'live', result: 'not-sent' })).toBe('Nothing was sent: the form did not send its message.');
    // On a page with several forms, the report says which one it was.
    expect(formSendNote({ ...live, result: 'sent', status: 200 }, FORM, '“Send us a message”')).toBe(
      'Sent from “Send us a message” to formspree.io/f/mknqwzrb. Check the service to see the message arrived.'
    );
    expect(formSendNote({ id: FORM.id, kind: 'live', result: 'invalid' }, FORM, 'The form in the footer')).toBe(
      'Nothing was sent: the form in the footer has answers missing or not valid. Correct them and test again.'
    );
    // Without a destination of its own, the report falls back to the form's.
    expect(formSendNote({ id: FORM.id, kind: 'live', result: 'sending' }, FORM)).toBe(
      'One message, on its way to formspree.io/f/mknqwzrb…'
    );
  });

  describe('an address on the previewed site itself, such as one of its own API endpoints (#2235)', () => {
    // The preview server's origin: its port changes every run, and the published site never sends there.
    const PREVIEW = 'http://127.0.0.1:54658';
    const OWN: PreviewForm = { ...FORM, destination: `${PREVIEW}/api/waitlist` };

    it('names the published route, never the preview server’s port', () => {
      expect(publishedDestination(OWN.destination, { origin: PREVIEW, base: 'https://veldcompute.dev' })).toBe(
        'veldcompute.dev/api/waitlist'
      );
      expect(publishedDestination(`${PREVIEW}/api/waitlist?list=beta`, { origin: PREVIEW, base: 'https://veldcompute.dev' })).toBe(
        'veldcompute.dev/api/waitlist?list=beta'
      );
      // Without a public URL, the site's own route.
      expect(publishedDestination(OWN.destination, { origin: PREVIEW, base: '' })).toBe('this site’s /api/waitlist');
      // Under a sub-path, where the address goes depends on how the form wrote it, so the route says it.
      expect(publishedDestination(OWN.destination, { origin: PREVIEW, base: 'https://example.com/studio' })).toBe(
        'this site’s /api/waitlist'
      );
      expect(formDestinationNote(OWN, { origin: PREVIEW, base: 'https://veldcompute.dev' })).toBe(
        'On the published site, “Send us a message” sends to veldcompute.dev/api/waitlist.'
      );
      expect(formDestinationNote(OWN, { origin: PREVIEW })).toBe(
        'On the published site, “Send us a message” sends to this site’s /api/waitlist.'
      );
      expect(publishedDestination(`${PREVIEW}/api/waitlist?list=beta`, { origin: PREVIEW })).toBe('this site’s /api/waitlist?list=beta');
      expect(publishedDestination(OWN.destination, { origin: PREVIEW, base: 'https://veldcompute.dev:8443' })).toBe(
        'veldcompute.dev:8443/api/waitlist'
      );
      // Before the preview is ready there is no origin to recognise.
      expect(publishedDestination(OWN.destination, { origin: null, base: 'https://veldcompute.dev' })).toBe('127.0.0.1:54658/api/waitlist');
      // The same host on another scheme or port is another server, not the site.
      expect(publishedDestination('https://127.0.0.1:54658/api/waitlist', { origin: PREVIEW, base: 'https://veldcompute.dev' })).toBe(
        '127.0.0.1:54658/api/waitlist'
      );
      expect(publishedDestination('http://127.0.0.1:3000/api/waitlist', { origin: PREVIEW, base: 'https://veldcompute.dev' })).toBe(
        '127.0.0.1:3000/api/waitlist'
      );
      // An address on another site keeps its own, public URL or not.
      expect(publishedDestination(FORM.destination, { origin: PREVIEW, base: 'https://veldcompute.dev' })).toBe('formspree.io/f/mknqwzrb');
      expect(formDestinationNote(FORM, { origin: PREVIEW, base: 'https://veldcompute.dev' })).toBe(
        'On the published site, “Send us a message” sends to formspree.io/f/mknqwzrb.'
      );
    });

    it('says a real test goes to the endpoint the preview runs, by its route', () => {
      const site = { origin: PREVIEW, base: 'https://veldcompute.dev' };
      expect(testDestination(OWN.destination, site)).toBe('this site’s /api/waitlist in Preview');
      expect(testDestination(FORM.destination, site)).toBe('formspree.io/f/mknqwzrb');
      // Without the preview's origin, nothing is the site's own.
      expect(testDestination(OWN.destination)).toBe('127.0.0.1:54658/api/waitlist');
      const live = { id: OWN.id, kind: 'live' as const, destination: OWN.destination };
      expect(formSendNote({ ...live, result: 'sending' }, OWN, undefined, site)).toBe(
        'One message, on its way to this site’s /api/waitlist in Preview…'
      );
      expect(formSendNote({ ...live, result: 'sent', status: 303, redirected: `${PREVIEW}/thanks/` }, OWN, undefined, site)).toBe(
        'Sent to this site’s /api/waitlist in Preview, which passed it on to this site’s /thanks/ in Preview. Check the service to see the message arrived.'
      );
      // A service that passes a test back to the site, and a report about a form no longer on the page.
      expect(
        formSendNote(
          { id: FORM.id, kind: 'live', result: 'sent', status: 200, destination: FORM.destination, redirected: `${PREVIEW}/thanks/` },
          FORM,
          undefined,
          site
        )
      ).toBe(
        'Sent to formspree.io/f/mknqwzrb, which passed it on to this site’s /thanks/ in Preview. Check the service to see the message arrived.'
      );
      expect(formSendNote({ ...live, result: 'unreadable' }, undefined, undefined, site)).toBe(
        'The real test to this site’s /api/waitlist in Preview got no reply the editor could read. The message may still have arrived: check the service before you test again.'
      );
    });

    it('says a send to one of the site’s own API endpoints is real, unless a real test is offered for that form (#2828)', () => {
      const code: PreviewForm = { ...OWN, id: 'own', live: false };
      expect(practiceSentNote([{ ...FORM, live: false }], PREVIEW)).toBe('Nothing is sent.');
      expect(practiceSentNote([FORM], PREVIEW)).toBe('Only a real test is sent.');
      // The theme's form that says it sends there (#1879) is practised and offered a real test.
      expect(practiceSentNote([OWN], PREVIEW)).toBe('Only a real test is sent.');
      expect(practiceSentNote([code], PREVIEW)).toBe('Only a send to the site’s own API is sent.');
      expect(practiceSentNote([FORM, code], PREVIEW)).toBe('Only a real test, and a send to the site’s own API, is sent.');
      // An /api/ address on another site is a service's, practised like any other.
      expect(practiceSentNote([{ ...code, destination: 'https://forms.example/api/interest' }], PREVIEW)).toBe('Nothing is sent.');
      // A page of the site's own, or no preview origin, sends nothing real.
      expect(practiceSentNote([{ ...code, destination: `${PREVIEW}/contact/` }], PREVIEW)).toBe('Nothing is sent.');
      expect(practiceSentNote([code], null)).toBe('Nothing is sent.');
    });

    it('says Component Studio’s canvas sends to the site’s own API for real, offers no real test, and practises the theme’s form there (#3039)', () => {
      const code: PreviewForm = { ...OWN, id: 'own', live: false };
      const REAL = 'A send from its code to the site’s own API is real.';
      expect(practiceSentNote([code], PREVIEW, true)).toBe(REAL);
      // A form whose code sends where its action does not say (or with no action at all), as a code component's does.
      expect(practiceSentNote([{ ...code, service: 'none', destination: '' }], PREVIEW, true)).toBe(REAL);
      expect(practiceSentNote([{ ...code, destination: 'https://forms.example/api/interest' }], PREVIEW, true)).toBe(REAL);
      // No real test is offered in Studio, so a theme's form a real test would be offered for elsewhere says nothing of one.
      expect(practiceSentNote([FORM], PREVIEW, true)).toBe('Nothing is sent.');
      // The theme's form that says it sends to the site's own API (#1879) still practises in Studio.
      expect(practiceSentNote([OWN], PREVIEW, true)).toBe('Nothing is sent.');
      expect(practiceSentNote([OWN, code], PREVIEW, true)).toBe(REAL);
      expect(practiceSentNote([code, FORM], PREVIEW, true)).toBe(REAL);
    });
  });
});

describe('the form a real test sends from, as the panel and the page say it (#6852)', () => {
  const MARKED: FormMarked = { id: FORM.id, shown: true, inView: true, fields: 4, answered: 0, missing: [] };

  it('reads the page’s report on the ringed form, and nothing that is not one', () => {
    expect(formMarkedOf({ id: FORM.id, shown: true, inView: false, fields: 4, answered: 2, missing: ['Email', '', 3, ' '] })).toEqual({
      id: FORM.id,
      shown: true,
      inView: false,
      fields: 4,
      answered: 2,
      missing: ['Email']
    });
    expect(formMarkedOf({ id: FORM.id, gone: true })).toEqual({
      id: FORM.id,
      gone: true,
      shown: false,
      inView: false,
      fields: 0,
      answered: 0,
      missing: []
    });
    expect(formMarkedOf({ shown: true })).toBeNull();
    // More answers than fields, or counts that are not counts, never say more than the form holds.
    expect(formMarkedOf({ id: 'x', fields: 2, answered: 9 })?.answered).toBe(2);
    expect(formMarkedOf({ id: 'x', fields: -1, answered: 1.5 })).toMatchObject({ fields: 0, answered: 0 });
    expect(formMarkedOf({ id: 'x', missing: Array.from({ length: 20 }, (_, i) => `Field ${i}`) })?.missing).toHaveLength(8);
  });

  it('says what the form holds by counts and required names, never its answers', () => {
    expect(nameRun(['Name'])).toBe('Name');
    expect(nameRun(['Name', 'Email', 'Message'])).toBe('Name, Email and Message');
    expect(fillNote({ ...MARKED, fields: 0 })).toEqual({ text: 'This form has no fields to fill in.', short: false });
    expect(fillNote({ ...MARKED, missing: ['Name', 'Email', 'Message'] })).toEqual({
      text: 'None filled in yet. Name, Email and Message are required.',
      short: true
    });
    expect(fillNote(MARKED)).toEqual({ text: 'None filled in yet.', short: false });
    expect(fillNote({ ...MARKED, answered: 4 })).toEqual({ text: 'All 4 filled in.', short: false });
    expect(fillNote({ ...MARKED, fields: 1, answered: 1 })).toEqual({ text: 'Filled in.', short: false });
    expect(fillNote({ ...MARKED, answered: 3 })).toEqual({ text: '3 of 4 filled in. Only optional fields are blank.', short: false });
    expect(fillNote({ ...MARKED, answered: 2, missing: ['Project details'] })).toEqual({
      text: '2 of 4 filled in. Project details is required.',
      short: true
    });
    // Every field answered, yet a required box in a group is unticked: that is what it says, not that all is filled in.
    expect(fillNote({ ...MARKED, answered: 4, missing: ['I agree to the terms'] })).toEqual({
      text: 'I agree to the terms is required.',
      short: true
    });
    // A sentence starts with a capital, unless the name has one of its own inside it.
    expect(fillNote({ ...MARKED, answered: 1, missing: ['email'] }).text).toBe('1 of 4 filled in. Email is required.');
    expect(fillNote({ ...MARKED, answered: 1, missing: ['iPhone model'] }).text).toBe('1 of 4 filled in. iPhone model is required.');
  });

  it('keeps a practice send made during a real test beside it, whichever answers first', () => {
    const practice = (result: FormSend['result']): FormSend => ({ id: 'other', kind: 'practice', result });
    const live = (result: FormSend['result']): FormSend => ({ id: FORM.id, kind: 'live', result, destination: FORM.destination });
    // While the test is on its way, a practice send goes beside it and the test keeps its place.
    let place = placeSend(practice('sending'), true, null);
    expect(place).toEqual({ aside: practice('sending'), overlapping: 'other' });
    expect(place.last).toBeUndefined();
    // The test answers first: its verdict takes the last send's place, and the practice send stays beside it.
    place = placeSend(live('sent'), false, place.overlapping);
    expect(place).toEqual({ last: live('sent'), overlapping: 'other' });
    expect(place.aside).toBeUndefined();
    // The practice reply that lands after it goes beside the verdict too, never over it.
    place = placeSend(practice('success'), false, place.overlapping);
    expect(place).toEqual({ aside: practice('success'), overlapping: null });
    expect(place.last).toBeUndefined();
    // The next practice send of its own takes the place of both.
    expect(placeSend(practice('sending'), false, null)).toEqual({ last: practice('sending'), aside: null, overlapping: null });
    // A practice reply that lands while the test is still on its way stays beside it.
    expect(placeSend(practice('error'), true, 'other')).toEqual({ aside: practice('error'), overlapping: null });
    // A send from another form, once the test has settled, is a send of its own.
    expect(placeSend({ ...practice('success'), id: 'third' }, false, 'other')).toEqual({
      last: { ...practice('success'), id: 'third' },
      aside: null,
      overlapping: null
    });
    // Clearing (a new test, a new page) clears both.
    expect(placeSend(null, true, 'other')).toEqual({ last: null, aside: null, overlapping: null });
  });

  it('says a practice send beside a real test sent nothing, not the test', () => {
    const send: FormSend = { id: FORM.id, kind: 'practice', result: 'success' };
    expect(formSendNote(send, FORM, undefined, undefined, true)).toBe(
      'The form showed its success message. This practice send sent nothing.'
    );
    expect(formSendNote({ ...send, result: 'sending' }, FORM, '“Send us a message”', undefined, true)).toBe(
      '“Send us a message” is answering in the page. This practice send sends nothing.'
    );
    // On a page with several forms, a practice send still in the page says which form is answering.
    expect(formSendNote({ ...send, result: 'sending' }, FORM, '“Send us a message”')).toBe(
      '“Send us a message” is answering in the page. Nothing is being sent.'
    );
  });

  it('breaks an address only after its separators, and says where each form sends', () => {
    expect(addressPieces('forms.harbour-lane.test/f/design-consultations?source=contact-page')).toEqual([
      'forms.',
      'harbour-lane.',
      'test/',
      'f/',
      'design-consultations?',
      'source=',
      'contact-page'
    ]);
    expect(formRoute(FORM)).toEqual({ address: 'formspree.io/f/mknqwzrb', text: '' });
    expect(formRoute({ ...FORM, service: 'netlify', destination: '' })).toEqual({
      text: 'Netlify Forms, once the site is deployed on Netlify. Test delivery there.'
    });
    expect(formRoute({ ...FORM, service: 'none', destination: '' })).toEqual({
      text: 'Not connected to a form service yet. Choose one in its settings.'
    });
    expect(untestedWhy({ ...FORM, service: 'none', live: false })).toBe('not connected');
    expect(untestedWhy({ ...FORM, service: 'netlify', live: false })).toBe('test on Netlify');
    expect(untestedWhy({ ...FORM, live: false })).toBe('not testable from the editor');
  });
});
