import crypto from 'crypto';

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const FROM_EMAIL = process.env.FROM_EMAIL || 'onboarding@resend.dev';

async function redisCommand(...args) {
  if (!REDIS_URL || !REDIS_TOKEN) return null;
  try {
    const res = await fetch(REDIS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.result;
  } catch {
    return null;
  }
}

async function sendEmail(to, subject, html) {
  if (!RESEND_API_KEY) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM_EMAIL, to, subject, html }),
    });
    return res.ok;
  } catch { return false; }
}

const PLAN_GAMEPASS = {
  week: '2108295086',
  basic: '2108295086',
  month: '2111013098',
  premium: '2111013098',
};
const BLOCKED_OWNER_NAMES = new Set(['jasperizen', 'flawedbysky']);
const BLOCKED_OWNER_IDS = new Set(['10542404737', '12010858561']);

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { email, plan, robloxUser, robloxUserId } = req.body;
  if (!email || !plan || !robloxUser || !robloxUserId) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const emailKey = email.toLowerCase().trim();
  const uid = String(robloxUserId);
  const gamepassId = PLAN_GAMEPASS[plan];
  if (!gamepassId) {
    return res.status(400).json({ error: 'Invalid plan selected' });
  }

  if (BLOCKED_OWNER_NAMES.has(robloxUser.trim().toLowerCase()) || BLOCKED_OWNER_IDS.has(uid)) {
    return res.status(403).json({ error: 'Gamepass owner account is not allowed.' });
  }

  const claimKey = `${uid}:${gamepassId}`;
  const alreadyUsed =
    (await redisCommand('SISMEMBER', 'roblox-used-set', claimKey)) ||
    (await redisCommand('SISMEMBER', 'roblox-used-set', uid));
  if (alreadyUsed) {
    return res.status(400).json({
      error: 'This gamepass has already been used to claim a key. Purchase again to get another key.',
    });
  }

  try {
    const invRes = await fetch(
      `https://inventory.roblox.com/v1/users/${uid}/items/GamePass/${gamepassId}`,
      { headers: { Accept: 'application/json' } }
    );
    if (invRes.ok) {
      const invData = await invRes.json();
      if (!invData?.data || invData.data.length === 0) {
        return res.status(400).json({ error: 'You do not own this gamepass yet.' });
      }
    }
  } catch {
    // Allow fallback if Roblox inventory API temporarily errors after client check
  }

  const raw = await redisCommand('GET', 'user:' + emailKey);
  const user = raw
    ? typeof raw === 'string'
      ? JSON.parse(raw)
      : raw
    : { email: emailKey, username: robloxUser, createdAt: new Date().toISOString() };

  const key = 'SKY-' + Array.from({length: 4}, () => crypto.randomBytes(2).toString('hex').toUpperCase()).join('-');
  const sessionToken = crypto.randomBytes(32).toString('hex');

  user.plan = plan;
  user.licenseKey = key;
  user.robloxUser = robloxUser;
  user.robloxUserId = uid;
  user.purchasedAt = new Date().toISOString();

  await redisCommand('SET', 'user:' + emailKey, JSON.stringify(user));
  await redisCommand('SET', 'session:' + sessionToken, emailKey, 'EX', 2592000);
  await redisCommand('SADD', 'roblox-used-set', claimKey);
  await redisCommand('SET', 'roblox-used:' + claimKey, emailKey);

  const planName = plan === 'premium' ? 'Sky Premium' : 'Sky Basic';
  const emailSent = await sendEmail(emailKey, 'Your Sky License Key', `
    <div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:32px;">
      <h2 style="color:#a855f7;">Welcome to ${planName}</h2>
      <p>Thanks for your purchase, <b>${robloxUser}</b>!</p>
      <div style="background:#1a1a2e;border:1px solid #333;border-radius:8px;padding:16px;margin:20px 0;">
        <p style="color:#888;margin:0 0 4px;font-size:12px;">YOUR LICENSE KEY</p>
        <p style="color:#a855f7;font-size:20px;font-weight:bold;margin:0;letter-spacing:1px;">${key}</p>
      </div>
      <p style="color:#666;font-size:13px;">Use this key on the Sky dashboard to activate your access.</p>
    </div>
  `);

  return res.status(200).json({ success: true, licenseKey: key, sessionToken, plan, emailSent });
}
