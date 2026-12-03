/** The connection for a web server target's protocol (#2658): SFTP or explicit FTPS, and never plain FTP. */
import type { WebServerConnector } from './web-server';
import { connectFtps } from './web-server-ftps';
import { connectSftp } from './web-server-sftp';

export const connectWebServer: WebServerConnector = (target, signal, log) => (target.protocol === 'sftp' ? connectSftp(target, signal, log) : connectFtps(target, signal, log));
