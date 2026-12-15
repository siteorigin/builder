/**
 * Publishing straight to a hosting provider (#2492) reaches the main process on channels of its own: each method the
 * preload offers invokes the channel the IPC contract names for it, which the main process hands to the controller
 * method of the same name. Its progress events reach the editor of this computer's project only, never while a live
 * session's remote project is shown.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IPC } from '@shared/ipc-contract';
import { mainSource } from './helpers/main-source';

const preload = readFileSync('src/preload/index.ts', 'utf8');
const main = mainSource();
const transport = readFileSync('src/renderer/src/lib/transport.ts', 'utf8');
/** The renderer's device channels, as transport.ts lists them. */
const deviceChannels = transport.slice(
  transport.indexOf('DEVICE_CHANNELS'),
  transport.indexOf(']);', transport.indexOf('DEVICE_CHANNELS'))
);

describe('the hosting IPC', () => {
  it.each([
    'hostingStatus',
    'hostingConnect',
    'hostingDisconnect',
    'hostingSignIn',
    'hostingSignInCancel',
    'hostingListSites',
    'hostingCreateSite',
    'hostingBinding',
    'hostingSetBinding',
    'hostingDetectLinks',
    'hostingSetWebServer',
    'hostingBrowseWebServer',
    'hostingTrustServer',
    'hostingConfirmWebServerApp',
    'hostingProductionUrl',
    'hostingPublish',
    'hostingCancel',
    'hostingRestartApp',
    'hostingDeployments',
    'hostingDiscardPreview',
    'hostingDestinations',
    'hostingChangeDestination',
    'hostingRollback',
    'hostingEnv',
    'hostingSetEnv',
    'hostingRemoveEnv',
    'hostingPublishScripts',
    'hostingSetPublishHooks',
    'hostingDomains',
    'hostingAddDomain',
    'hostingCheckDomain',
    'hostingDomainDns',
    'hostingRemoveDomain',
    'hostingDnsManager',
    'publishingFormer',
    'publishingAdopt'
  ])('project.%s invokes its own channel, which the main process hands to the controller', (method) => {
    expect(IPC[`project:${method}` as keyof typeof IPC]?.api).toBe(`project.${method}`);
    const at = main.indexOf(`handle('project:${method}'`);
    expect(at).toBeGreaterThan(-1);
    expect(main.indexOf(`handle('project:${method}'`, at + 1)).toBe(-1);
    const body = main.slice(at, main.indexOf('handle(', at + 1));
    expect(body).toContain(`controller.${method}(`);
  });

  it('refuses choosing the target, publishing, restarting a web server’s app, rolling back, discarding a preview, setting a host variable, choosing publish scripts or adding, checking and removing a domain in a project open read-only, before the controller is asked', () => {
    for (const method of [
      'hostingSetBinding',
      'hostingSetWebServer',
      'hostingBrowseWebServer',
      'hostingTrustServer',
      'hostingConfirmWebServerApp',
      'hostingPublish',
      'hostingRestartApp',
      'hostingRollback',
      'hostingDiscardPreview',
      'hostingChangeDestination',
      'hostingSetEnv',
      'hostingRemoveEnv',
      'hostingSetPublishHooks',
      'hostingAddDomain',
      'hostingCheckDomain',
      'hostingRemoveDomain',
      'publishingAdopt'
    ]) {
      const at = main.indexOf(`handle('project:${method}'`);
      const body = main.slice(at, main.indexOf('handle(', at + 1));
      // Read-only answers the refusal; only a writable project reaches the controller.
      expect(body.replace(/\s+/g, ' ')).toMatch(
        new RegExp(`=> unlessReadOnly\\((READ_ONLY|\\{ \\.\\.\\.READ_ONLY, warnings: \\[\\] \\}), \\(\\) => controller\\.${method}\\(`)
      );
    }
  });

  it('hands every argument on: the kind of site to make, and the binding and request a variable is read or set with', () => {
    const body = (method: string) => {
      const at = main.indexOf(`handle('project:${method}'`);
      return main.slice(at, main.indexOf('handle(', at + 1)).replace(/\s+/g, ' ');
    };
    expect(body('hostingCreateSite')).toContain(
      '(provider: unknown, accountId: unknown, name: unknown, kind?: unknown, connectionId?: unknown) => controller.hostingCreateSite(provider, accountId, name, kind, connectionId)'
    );
    expect(body('hostingProductionUrl')).toContain('(bindingId: unknown) => controller.hostingProductionUrl(undefined, bindingId)');
    // Which account (#2653): the connection a host's controls list, make, connect in place of and disconnect with.
    expect(body('hostingListSites')).toContain('controller.hostingListSites(provider, connectionId)');
    expect(body('hostingDisconnect')).toContain('controller.hostingDisconnect(provider, connectionId)');
    expect(body('hostingConnect')).toContain('controller.hostingConnect(provider, token, replace)');
    expect(body('hostingEnv')).toContain('(bindingId: unknown) => controller.hostingEnv(bindingId)');
    // The way of publishing whose link files are offered (#4561).
    expect(body('hostingDetectLinks')).toContain('(mode: unknown, provider?: unknown) => controller.hostingDetectLinks(mode, provider)');
    expect(body('hostingBrowseWebServer')).toMatch(/\(request: unknown\) =>[^\n]*controller\.hostingBrowseWebServer\(request\)/);
    // The app the author's word is for, and the values it was shown with (#3343), in that order.
    expect(body('hostingConfirmWebServerApp')).toMatch(
      /\(bindingId: unknown, setup: unknown\) =>[^\n]*controller\.hostingConfirmWebServerApp\(bindingId, setup\)/
    );
    expect(body('hostingSetEnv')).toMatch(/\(request: unknown\) =>[^\n]*controller\.hostingSetEnv\(request\)/);
    expect(body('hostingRemoveEnv')).toMatch(/\(request: unknown\) =>[^\n]*controller\.hostingRemoveEnv\(request\)/);
    // The publish scripts kept for a target (#4560), as the editor asked, and listed with nothing asked.
    expect(body('hostingSetPublishHooks')).toMatch(/\(request: unknown\) =>[^\n]*controller\.hostingSetPublishHooks\(request\)/);
    expect(body('hostingPublishScripts')).toContain('() => controller.hostingPublishScripts()');
    expect(body('hostingDomains')).toContain('(bindingId: unknown) => controller.hostingDomains(bindingId)');
    expect(body('hostingDnsManager')).toContain('(names: unknown) => controller.hostingDnsManager(names)');
    for (const method of ['hostingAddDomain', 'hostingCheckDomain', 'hostingDomainDns', 'hostingRemoveDomain'])
      expect(body(method)).toMatch(new RegExp(`\\(request: unknown\\) =>[^\\n]*controller\\.${method}\\(request\\)`));
  });

  it('lets the editor hear a publish’s stages, as the shown project’s events, never the device’s', () => {
    expect(preload).toMatch(/ALLOWED_EVENTS = new Set\(\[[^\]]*'hosting:progress'/);
    expect(deviceChannels).toContain("'create:progress'");
    expect(deviceChannels).not.toContain('hosting:progress');
  });
});
