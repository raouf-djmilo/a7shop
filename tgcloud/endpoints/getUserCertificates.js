/**
 * POST /api/getUserCertificates
 * Lists all saved Personal Cert Vault entries belonging to the authenticated caller.
 */

import { db } from 'sdk';
import { desc, eq } from 'sdk/db';
import { userCertificates } from '../schema.js';
import { requireTgUser, serializeVaultCertificate } from '../lib/serializers.js';

export default async function (_input, ctx) {
  const tgUser = requireTgUser(ctx);

  const rows = await db
    .select()
    .from(userCertificates)
    .where(eq(userCertificates.telegramId, Number(tgUser.id)))
    .orderBy(desc(userCertificates.isDefault), desc(userCertificates.createdAt))
    .limit(20)
    .all();

  return {
    certificates: rows.map(serializeVaultCertificate),
  };
}
