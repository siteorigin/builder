import { createInvitation, deriveBootstrapKeys, parseFragment, signDeviceClaim } from '../../src/shared/editorial/bootstrap';
import { newId, toBase64Url } from '../../src/shared/editorial/bytes';
import {
  sealDecision,
  sealSubmission,
  submissionDigest,
  type SealedDecision,
  type SealedSubmission
} from '../../src/shared/editorial/envelope';
import type { ClaimChallenge } from '../../src/shared/editorial/mailbox';
import type { SigningKeyPair } from '../../src/shared/editorial/signatures';
import type { InvitationPayload } from '../../src/shared/editorial/briefs';
import type { SignedDeviceClaim, SubmissionEnvelope } from '../../src/shared/editorial/wire';
import type { MailboxTransport } from '../../src/main/editorial/mailbox-client';
import { entryBody, picture, type World } from './editorial-fixtures';
import { randomAddress, type Relay } from './relay-harness';

/**
 * Sealed messages and links for the contributor mailbox's tests, made with the protocol's own code: a writer's
 * submission, a reviewer's decision about it, an owner's new link, and a device's claim of one.
 */

/** Frames as a request carries them: base64url, one per chunk. */
export const frames64 = (frames: readonly Uint8Array[]): string[] => frames.map((f) => toBase64Url(f));

/** The world's writer's submission answering its brief, with no attachments, sealed at `now`. */
export function writerSubmission(world: World, now: number): Promise<SealedSubmission> {
  return sealSubmission({
    invitation: world.writer.invitation,
    assignmentId: world.brief.assignmentId,
    device: world.writer.device,
    body: entryBody(world, []),
    attachments: [],
    now
  });
}

/**
 * The world's writer's submission with a PNG photo of each of `sizes` bytes attached, sealed at `now`, with the photos
 * it carries: its envelope, its body's frames and each photo's.
 */
export async function photoSubmission(world: World, now: number, sizes: readonly number[]) {
  const photos = sizes.map((bytes, i) => ({ attachmentId: newId(), bytes: picture('png', bytes, i + 1) }));
  const sealed = await sealSubmission({
    invitation: world.writer.invitation,
    assignmentId: world.brief.assignmentId,
    device: world.writer.device,
    body: entryBody(
      world,
      photos.map((p) => ({ attachmentId: p.attachmentId, kind: 'png' as const, bytes: p.bytes.length }))
    ),
    attachments: photos,
    now
  });
  return { sealed, photos };
}

/** A decision about `subject`, by the owner or the world's Editor, sealed to the owner and (unless `writer` is false) the writer. */
export async function decisionAbout(
  world: World,
  subject: SubmissionEnvelope,
  signer: 'owner' | 'editor',
  now: number,
  writer = true
): Promise<SealedDecision> {
  return sealDecision({
    mailboxId: world.mailboxId,
    signer:
      signer === 'owner'
        ? { kind: 'owner', key: world.owner.signing }
        : { kind: 'grant', grantId: world.editor.scope.grantId, generation: world.editor.scope.generation, device: world.editor.device },
    subject: { submissionId: subject.context.submissionId, envelopeDigest: await submissionDigest(subject) },
    ownerKey: world.owner.publicKey,
    writer: writer
      ? { grantId: world.writer.scope.grantId, generation: world.writer.scope.generation, encryptionKey: world.writer.publicKey }
      : undefined,
    body: { v: 1, decision: 'request-changes', feedback: 'Tighter, please.' },
    now
  });
}

/** A new link for an invitation, as the owner's Builder makes it. */
export function newLink(world: World, invitation: InvitationPayload) {
  return createInvitation(invitation, world.owner.signing);
}

/** The lookup ID a link's fragment yields for its mailbox. */
export async function lookupIdOf(fragment: string, mailboxId: string): Promise<string> {
  return (await deriveBootstrapKeys(parseFragment(fragment)!, mailboxId)).lookupId;
}

/** A device's claim of a link, answering the relay's claim challenge. */
export async function claimFor(fragment: string, challenge: ClaimChallenge, device: SigningKeyPair): Promise<SignedDeviceClaim> {
  const keys = await deriveBootstrapKeys(parseFragment(fragment)!, challenge.mailboxId);
  return signDeviceClaim(keys, device, { ...challenge, deviceKey: device.publicKey });
}

/** The owner's Builder's way to the relay: its requests and its wakeup socket, through the simulator. */
export function relayTransport(relay: Relay): MailboxTransport {
  return {
    fetch: (url, init) =>
      relay.fetch(url, { method: init.method, headers: { ...init.headers, 'cf-connecting-ip': randomAddress() }, body: init.body }),
    socket(url, events) {
      let ws: NonNullable<Awaited<ReturnType<Relay['fetch']>>['webSocket']> | null = null;
      let closed = false;
      void relay.fetch(url.replace(/^ws/, 'http'), { headers: { upgrade: 'websocket' } }).then(
        (response) => {
          const socket = response.webSocket!;
          ws = socket;
          socket.accept();
          socket.addEventListener('message', (e) => events.message(String(e.data)));
          socket.addEventListener('close', (e) => events.close(e.code, e.reason));
          if (closed) socket.close();
          else events.open();
        },
        (e: unknown) => events.close(1006, String(e))
      );
      return {
        send: (text) => ws?.send(text),
        close: () => {
          closed = true;
          try {
            ws?.close();
          } catch {
            // Closed already.
          }
        }
      };
    }
  };
}
