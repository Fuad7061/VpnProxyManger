'use strict';

const crypto = require('crypto');

const MAGIC = 'VPMBACKUP1';

function deriveKey(password, salt) {
  return crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 });
}

function createEncryptedBackup(payloadObj, password) {
  if (!password || String(password).length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return JSON.stringify({
    format: MAGIC,
    version: 2,
    created_at: new Date().toISOString(),
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64'),
  });
}

function openEncryptedBackup(rawContent, password) {
  if (!password) throw new Error('Backup password is required');
  let envelope;
  try {
    envelope = JSON.parse(String(rawContent));
  } catch {
    throw new Error('Invalid backup file format');
  }
  if (!envelope || envelope.format !== MAGIC || !envelope.salt || !envelope.iv || !envelope.tag || !envelope.data) {
    throw new Error('Unrecognized backup file');
  }

  try {
    const key = deriveKey(password, Buffer.from(envelope.salt, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, 'base64')),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch {
    throw new Error('Wrong password or corrupted backup file');
  }
}

module.exports = {
  createEncryptedBackup,
  openEncryptedBackup,
};
