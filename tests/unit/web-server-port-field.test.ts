/**
 * The web server form's Port follows the protocol when it is the protocol's default (#3288): a saved SFTP server on 22
 * opens with Port empty, and switching it to FTPS reads 21, while a port the author chose stays as typed.
 */
import { describe, expect, it } from 'vitest';
import { WEB_SERVER_DEFAULT_PORTS, webServerPortField, webServerPortOnProtocol } from '@shared/hosting';

describe('web server Port field', () => {
  it('opens a saved server on its default port with Port empty', () => {
    expect(webServerPortField('sftp', 22)).toBe('');
    expect(webServerPortField('ftps', 21)).toBe('');
  });

  it('opens a saved server on any other port with that port typed', () => {
    expect(webServerPortField('sftp', 2222)).toBe('2222');
    // The other protocol's default is a port the author chose for this one.
    expect(webServerPortField('ftps', 22)).toBe('22');
    expect(webServerPortField('sftp', 21)).toBe('21');
  });

  it("clears the old protocol's default typed in Port when the protocol changes", () => {
    expect(webServerPortOnProtocol('22', 'sftp', 'ftps')).toBe('');
    expect(webServerPortOnProtocol(' 22 ', 'sftp', 'ftps')).toBe('');
    expect(webServerPortOnProtocol('21', 'ftps', 'sftp')).toBe('');
    // The field takes digits as typed: 00022 is 22 all the same.
    expect(webServerPortOnProtocol('00022', 'sftp', 'ftps')).toBe('');
  });

  it('keeps any other port as typed when the protocol changes', () => {
    expect(webServerPortOnProtocol('2222', 'sftp', 'ftps')).toBe('2222');
    expect(webServerPortOnProtocol('', 'sftp', 'ftps')).toBe('');
    // 21 typed for SFTP is not SFTP's default: the author chose it.
    expect(webServerPortOnProtocol('21', 'sftp', 'ftps')).toBe('21');
  });

  it('leaves Port alone when the same protocol is chosen again', () => {
    expect(webServerPortOnProtocol('22', 'sftp', 'sftp')).toBe('22');
  });

  it('round-trips a saved SFTP server on 22 to FTPS on 21', () => {
    const port = webServerPortOnProtocol(webServerPortField('sftp', 22), 'sftp', 'ftps');
    expect(port.trim() ? Number(port) : WEB_SERVER_DEFAULT_PORTS.ftps).toBe(21);
  });
});
