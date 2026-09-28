// DEMIGOD operator CLI (CodePhantom Technologies).
//   npm run cli -- migrate
//   npm run cli -- create-admin --email ops@codephantom.example --name "CodePhantom Ops" [--role CODEPHANTOM_ADMIN]
//   npm run cli -- issue-licence --type FOUNDER --email owner@example.com [--devices 5] [--notes "..."]
//   npm run cli -- list-licences
//   npm run cli -- reset-mfa --email user@example.com      (lost authenticator; signs the user out everywhere)
//   npm run cli -- unlock --email user@example.com         (clear a login lockout)
//   npm run cli -- verify-email --email user@example.com   (mark an email verified after an out-of-band identity check)
// Passwords are read from DEMIGOD_ADMIN_PASSWORD or an interactive prompt — never from argv.
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { LICENCE_TYPES, ROLES, type LicenceType, type Role } from '../shared/domain';
import { loadConfig } from './config';
import { createDatabase, migrateToLatest } from './db/database';
import { AuditService } from './audit/service';
import { AuthService } from './auth/service';
import { FlagService } from './flags/service';
import { LicensingService } from './licensing/service';
import { createLogger } from './logger';

const CLI_ACTOR = { userId: null, role: 'CLI', ip: null };

async function readPassword(): Promise<string> {
  if (process.env.DEMIGOD_ADMIN_PASSWORD) return process.env.DEMIGOD_ADMIN_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const pw = await rl.question('Password (min 12 chars): ');
  rl.close();
  return pw;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string' },
      type: { type: 'string' },
      devices: { type: 'string' },
      notes: { type: 'string' },
      days: { type: 'string' },
    },
  });
  const config = loadConfig();
  const logger = createLogger('warn');
  const db = await createDatabase(config.DATABASE_URL);
  const applied = await migrateToLatest(db);
  const audit = new AuditService(db, logger);
  const flags = new FlagService(db, config, audit);
  const auth = new AuthService(db, config, flags, audit);
  const licensing = new LicensingService(db, config, audit);

  try {
    switch (command) {
      case 'migrate':
        console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database already up to date.');
        break;

      case 'create-admin': {
        if (!values.email || !values.name) throw new Error('--email and --name are required');
        const role = (values.role ?? 'CODEPHANTOM_ADMIN') as Role;
        if (!ROLES.includes(role) || role === 'USER') throw new Error(`--role must be ADMIN or CODEPHANTOM_ADMIN`);
        const password = await readPassword();
        if (password.length < 12) throw new Error('Admin passwords must be at least 12 characters.');
        const user = await auth.createUser({ email: values.email, displayName: values.name, password, role });
        await audit.record(CLI_ACTOR, { action: 'admin.staff_created', targetType: 'user', targetId: user.id, metadata: { role } });
        console.log(`Created ${role} ${user.email} (${user.id})`);
        break;
      }

      case 'issue-licence': {
        const type = (values.type ?? 'STANDARD').toUpperCase() as LicenceType;
        if (!LICENCE_TYPES.includes(type)) throw new Error(`--type must be one of ${LICENCE_TYPES.join(', ')}`);
        const email = values.email?.toLowerCase();
        const existing = email ? await db.selectFrom('users').select(['id', 'email', 'email_verified_at']).where('email', '=', email).executeTakeFirst() : undefined;
        // Only bind directly to an account whose email ownership is verified.
        const user = existing?.email_verified_at ? existing : undefined;
        if (existing && !user) console.log(`  NOTE: an account for ${email} exists but its email is not verified; the licence is reserved for the email and binds on activation.`);
        const { key, licence } = await licensing.issue(CLI_ACTOR, {
          type,
          maxDevices: values.devices ? Number(values.devices) : undefined,
          durationDays: values.days ? Number(values.days) : undefined,
          issuedToEmail: user ? null : (email ?? null),
          assignToUserId: user?.id ?? null,
          notes: values.notes ?? (type === 'FOUNDER' ? 'DEMIGOD FOUNDER LICENCE — issued by CodePhantom Technologies' : null),
        });
        console.log('\n  DEMIGOD LICENCE ISSUED');
        console.log(`  Type:        ${licence.type} (${licence.plan})`);
        console.log(`  Expires:     ${licence.expiresAt ?? 'Never'}`);
        console.log(`  Max devices: ${licence.maxDevices}`);
        console.log(`  Bound to:    ${user ? `account ${user.email}` : email ? `email ${email} (bound on first activation)` : 'first account to activate it'}`);
        console.log(`  Issuer:      ${licence.issuer}`);
        console.log(`\n  LICENCE KEY: ${key}\n`);
        console.log('  This key is not stored and cannot be shown again. Deliver it to the licensee over a secure channel.\n');
        break;
      }

      case 'list-licences': {
        for (const l of await licensing.list({ limit: 200, offset: 0 })) {
          console.log(`${l.id}  …${l.keyHint}  ${l.type.padEnd(12)} ${l.status.padEnd(9)} devices ${l.activeDevices}/${l.maxDevices}  expires ${l.expiresAt ?? 'never'}  ${l.userEmail ?? l.issuedToEmail ?? '(unassigned)'}`);
        }
        break;
      }

      case 'reset-mfa':
        if (!values.email) throw new Error('--email is required');
        await auth.resetMfa(CLI_ACTOR, values.email);
        console.log(`Two-factor authentication removed for ${values.email}; all sessions revoked.`);
        break;

      case 'unlock':
        if (!values.email) throw new Error('--email is required');
        await auth.unlock(CLI_ACTOR, values.email);
        console.log(`Login lockout cleared for ${values.email}.`);
        break;

      case 'verify-email': {
        if (!values.email) throw new Error('--email is required');
        const res = await db.updateTable('users').set({ email_verified_at: new Date().toISOString() }).where('email', '=', values.email.toLowerCase()).executeTakeFirst();
        if (Number(res.numUpdatedRows) === 0) throw new Error('User not found.');
        await audit.record(CLI_ACTOR, { action: 'admin.email_verified_manually', targetType: 'user', metadata: { email: values.email.toLowerCase() } });
        console.log(`Email marked verified for ${values.email}.`);
        break;
      }

      default:
        console.log('Commands: migrate | create-admin | issue-licence | list-licences | reset-mfa | unlock | verify-email');
        process.exitCode = 1;
    }
  } finally {
    await db.destroy();
  }
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
