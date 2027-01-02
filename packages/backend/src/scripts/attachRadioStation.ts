/**
 * Attach official radio stations to their profiles, switch them on and put them on
 * air. Run by an operator on the backend (the production image carries it, and
 * the LiveKit and database settings the room needs); nothing here signs in as a
 * profile and nothing is seeded by a migration.
 *
 * A station is plain data: a profile (a Mention handle such as
 * `gothamist.com@bsky.social`, or an Oxy account id), the station's name, its
 * official site, its stream URL, an optional category and language (taken from the
 * profile when left out), an optional licence (name and URL, shown on the room) and
 * `termsChecked`, the operator's confirmation that the station's terms allow it.
 * The station's room is then created and kept live by the server itself
 * (`services/radioStations/radioRooms.ts`), at once by this command and from then
 * on by the reconciler at boot and every minute.
 *
 * It is idempotent: a station already attached and on air is reported `unchanged`
 * and left alone, and one whose data changed is updated and restarted. It previews
 * unless given `--apply`; `--dry-run` says the same explicitly and wins over
 * `--apply`. A preview reads the profile and probes the stream, and writes nothing.
 *
 *   # the approved list (packages/backend/data/radio-stations.json)
 *   bun run attach:radio-station -- --operator=<your Oxy account id>                  # preview
 *   bun run attach:radio-station -- --operator=<your Oxy account id> --apply
 *   bun run attach:radio-station -- --operator=<id> --apply --only=gothamist.com      # one station of the list
 *
 *   # one station, by flags
 *   bun run attach:radio-station -- --operator=<id> --apply \
 *     --profile=gothamist.com@bsky.social --name="WNYC FM" --site=https://www.wnyc.org/ \
 *     --stream=https://fm939.wnyc.org/wnycfm --category=news --language=en --terms-checked
 *
 * Other flags: `--file=<path>` (another list), `--clear-admin-disable` (switch on a
 * station an admin disabled; without it that station is refused).
 *
 * In production, in the compiled image: `bun packages/backend/dist/src/scripts/attachRadioStation.js ...`
 * as a one-off ECS task (`.github/scripts/run-one-shot-ecs-task.sh`;
 * docs/radio-rooms.md).
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { closePostgres, connectPostgres } from '../db/postgres';
import { oxy } from '../oxyClient';
import {
  applyAttach,
  parseStationSpec,
  planAttach,
  type AttachDeps,
  type AttachPlan,
  type StationSpec,
} from '../services/radioStations/attachRadioStation';
import { profileLanguage, validatePlayableStream } from '../services/radioStations/radioInput';
import { describeErrorSafely } from '../utils/error';

const DEFAULT_LIST = 'radio-stations.json';
const MENTION_WEB_URL = (process.env.MENTION_WEB_URL || 'https://mention.org').replace(/\/$/, '');

/** Where a room is listened to on Mention. */
export function listenUrl(roomId: string): string {
  return `${MENTION_WEB_URL}/live-rooms/${roomId}`;
}

export interface CommandOptions {
  apply: boolean;
  dryRun: boolean;
  operator?: string;
  file?: string;
  only?: string;
  clearAdminDisable: boolean;
  single?: Record<string, unknown>;
}

function flag(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

export function parseArgs(argv: readonly string[]): CommandOptions {
  const profile = flag(argv, 'profile');
  return {
    apply: argv.includes('--apply'),
    dryRun: argv.includes('--dry-run'),
    operator: flag(argv, 'operator'),
    file: flag(argv, 'file'),
    only: flag(argv, 'only'),
    clearAdminDisable: argv.includes('--clear-admin-disable'),
    single: profile
      ? {
          profile,
          stationName: flag(argv, 'name'),
          officialSiteUrl: flag(argv, 'site'),
          streamUrl: flag(argv, 'stream'),
          category: flag(argv, 'category'),
          language: flag(argv, 'language'),
          licenceName: flag(argv, 'licence-name'),
          licenceUrl: flag(argv, 'licence-url'),
          termsChecked: argv.includes('--terms-checked'),
        }
      : undefined,
  };
}

/** Find `data/` by walking up from this module: the compiled layout is not the source one. */
function resolveDataFile(name: string): string {
  let dir = __dirname;
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(dir, 'data', name);
    if (existsSync(candidate)) return candidate;
    dir = path.dirname(dir);
  }
  throw new Error(`Could not locate data/${name} above ${__dirname}`);
}

export async function loadSpecs(options: CommandOptions): Promise<StationSpec[]> {
  const raws: Array<{ raw: unknown; label: string }> = options.single
    ? [{ raw: options.single, label: '--profile' }]
    : (
        JSON.parse(
          await readFile(options.file ?? resolveDataFile(DEFAULT_LIST), 'utf8'),
        ) as unknown[]
      ).map((raw, index) => ({
        raw,
        label: `entry ${index + 1} (${(raw as { profile?: string })?.profile ?? '?'})`,
      }));

  const specs: StationSpec[] = [];
  const problems: string[] = [];
  for (const { raw, label } of raws) {
    const parsed = parseStationSpec(raw, label);
    if (parsed.ok) specs.push(parsed.value);
    else problems.push(parsed.message);
  }
  // A list with one bad entry is refused whole: a half-applied list is harder to reason about.
  if (problems.length > 0) throw new Error(`invalid station data:\n  ${problems.join('\n  ')}`);
  return options.only ? specs.filter((spec) => spec.profile.includes(options.only ?? '')) : specs;
}

/** A handle or an Oxy account id, to the account and its language. */
export const oxyProfileResolver: AttachDeps['resolveProfile'] = async (profile) => {
  const isId = !profile.includes('@') && !profile.includes('.');
  const user = isId ? (await oxy.users.getMany([profile]))[0] : await oxy.users.byUsername(profile);
  return user ? { id: user.id, language: profileLanguage(user) } : undefined;
};

function describe(plan: AttachPlan): string {
  const what = plan.blocked ? `BLOCKED (${plan.blocked})` : plan.action.toUpperCase();
  const changed = plan.changes.length > 0 ? ` [${plan.changes.join(', ')}]` : '';
  return `${what.padEnd(9)} ${plan.spec.profile} -> ${plan.spec.stationName}${changed}`;
}

export async function run(
  options: CommandOptions,
  out: (line: string) => void,
  deps: AttachDeps = { resolveProfile: oxyProfileResolver },
): Promise<{ failed: number; total: number }> {
  const apply = options.apply && !options.dryRun;
  if (apply && !options.operator) {
    throw new Error('--operator=<your Oxy account id> is required with --apply (the audit trail)');
  }
  const specs = await loadSpecs(options);
  out(
    `${apply ? 'APPLY' : 'PREVIEW (nothing is written; add --apply)'}: ${specs.length} station(s)`,
  );

  let failed = 0;
  for (const spec of specs) {
    try {
      const plan = await planAttach(spec, { clearAdminDisable: options.clearAdminDisable }, deps);
      out(describe(plan));
      if (plan.blocked) {
        failed += 1;
        continue;
      }
      const probe = await validatePlayableStream(spec.streamUrl);
      if (!probe.ok) {
        out(`          stream check failed: ${probe.message}`);
        if (apply) {
          failed += 1;
          continue;
        }
      }
      if (!apply) continue;
      const result = await applyAttach(plan, {
        operator: options.operator ?? '',
        clearAdminDisable: options.clearAdminDisable,
      });
      out(
        `          ${result.reconcile}: station=${result.stationId} room=${result.roomId ?? '-'}` +
          (result.roomId ? ` listen=${listenUrl(result.roomId)}` : ''),
      );
      if (result.reconcile === 'failed') failed += 1;
    } catch (error) {
      failed += 1;
      out(`FAILED    ${spec.profile}: ${describeErrorSafely(error)}`);
    }
  }
  out(
    `${specs.length - failed}/${specs.length} ok${failed > 0 ? `, ${failed} need attention` : ''}`,
  );
  return { failed, total: specs.length };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  await connectPostgres();
  try {
    const { failed } = await run(options, (line) => process.stdout.write(`${line}\n`));
    if (failed > 0) process.exitCode = 1;
  } finally {
    await closePostgres();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${describeErrorSafely(error)}\n`);
    process.exit(1);
  });
}
