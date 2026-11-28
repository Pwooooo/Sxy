import crypto from 'crypto';

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const FROM_EMAIL = process.env.FROM_EMAIL || 'onboarding@resend.dev';

const WHOP_API_KEY =
  process.env.WHOP_API_KEY ||
  'apik_ocIgHCP1bYV8q_C9260094_C_08f6d983c7abea1b395656bec046059875b0101593c50d3ae16abf7351efb2';
const WHOP_ACCOUNT_ID = process.env.WHOP_ACCOUNT_ID || 'biz_lqMFJktkLK4B3h';

const PLAN_MAP = {
  week: 'plan_3gf8ABtt6PqeJ',
  basic: 'plan_3gf8ABtt6PqeJ',
  month: 'plan_CWqkCuyVJPmoe',
  premium: 'plan_CWqkCuyVJPmoe',
};

const VALID_MEMBERSHIP_STATUSES = new Set(['active', 'completed', 'trialing']);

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
  } catch {
    return false;
  }
}

async function fetchWhopJson(url) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${WHOP_API_KEY}` },
  });
  if (!res.ok) return null;
  return res.json();
}

function extractEmail(record) {
  const raw =
    record?.user?.email ||
    record?.member?.email ||
    record?.email ||
    '';
  return String(raw).toLowerCase().trim();
}

async function findWhopPurchase(emailKey, targetPlanId) {
  const membershipsRes = await fetchWhopJson(
    `https://api.whop.com/api/v1/memberships?account_id=${WHOP_ACCOUNT_ID}&limit=100`
  );
  const memberships = Array.isArray(membershipsRes?.data) ? membershipsRes.data : [];

  const matchedMembership = memberships.find((m) => {
    const emailMatch = extractEmail(m) === emailKey;
    const planMatch = !targetPlanId || m.plan?.id === targetPlanId;
    const statusMatch = VALID_MEMBERSHIP_STATUSES.has(m.status) || m.valid === true;
    return emailMatch && planMatch && statusMatch;
  });

  if (matchedMembership) {
    return { id: matchedMembership.id, source: 'membership', record: matchedMembership };
  }

  const paymentsRes = await fetchWhopJson(
    `https://api.whop.com/api/v1/payments?account_id=${WHOP_ACCOUNT_ID}&limit=100`
  );
  const payments = Array.isArray(paymentsRes?.data) ? paymentsRes.data : [];

  const matchedPayment = payments.find((p) => {
    const emailMatch = extractEmail(p) === emailKey;
    const planMatch = !targetPlanId || p.plan?.id === targetPlanId;
    const statusMatch = p.status === 'paid' || p.substatus === 'succeeded';
    return emailMatch && planMatch && statusMatch;
  });

  if (matchedPayment) {
    return { id: matchedPayment.id, source: 'payment', record: matchedPayment };
  }

  return null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { email, plan } = req.body || {};
  if (!email || !plan) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const emailKey = email.toLowerCase().trim();
  const targetPlanId = PLAN_MAP[plan];
  if (!targetPlanId) {
    return res.status(400).json({ error: 'Invalid plan selected' });
  }

  try {
    const purchase = await findWhopPurchase(emailKey, targetPlanId);
    if (!purchase) {
      return res.status(404).json({
        error: 'No completed Whop purchase found for this email and plan yet. Complete checkout first, then try again.',
      });
    }

    const whopClaimId = String(purchase.id);
    const alreadyUsed = await redisCommand('SISMEMBER', 'whop-used-set', whopClaimId);
    if (alreadyUsed) {
      const owner = await redisCommand('GET', 'whop-used:' + whopClaimId);
      if (owner && owner !== emailKey) {
        return res.status(400).json({ error: 'This Whop purchase has already been claimed.' });
      }
      const rawExisting = await redisCommand('GET', 'user:' + emailKey);
      const existingUser = rawExisting
        ? typeof rawExisting === 'string'
          ? JSON.parse(rawExisting)
          : rawExisting
        : null;
      if (existingUser?.licenseKey) {
        const sessionToken = crypto.randomBytes(32).toString('hex');
        await redisCommand('SET', 'session:' + sessionToken, emailKey, 'EX', 2592000);
        return res.status(200).json({
          success: true,
          licenseKey: existingUser.licenseKey,
          sessionToken,
          plan: existingUser.plan || plan,
        });
      }
    }

    const raw = await redisCommand('GET', 'user:' + emailKey);
    const user = raw
      ? typeof raw === 'string'
        ? JSON.parse(raw)
        : raw
      : { email: emailKey, username: emailKey.split('@')[0], createdAt: new Date().toISOString() };

    const key =
      'SKY-' +
      Array.from({ length: 4 }, () => crypto.randomBytes(2).toString('hex').toUpperCase()).join('-');
    const sessionToken = crypto.randomBytes(32).toString('hex');

    user.plan = plan;
    user.licenseKey = key;
    user.paymentMethod = 'whop';
    user.whopId = whopClaimId;
    user.purchasedAt = new Date().toISOString();

    await redisCommand('SET', 'user:' + emailKey, JSON.stringify(user));
    await redisCommand('SET', 'session:' + sessionToken, emailKey, 'EX', 2592000);
    await redisCommand('SADD', 'whop-used-set', whopClaimId);
    await redisCommand('SET', 'whop-used:' + whopClaimId, emailKey);

    const planLabel = plan === 'month' || plan === 'premium' ? 'Sky Monthly (30 Days)' : 'Sky Weekly (7 Days)';
    const emailSent = await sendEmail(
      emailKey,
      'Your Sky License Key',
      `
      <div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:32px;">
        <h2 style="color:#ffffff;background:#09090b;padding:16px;border-radius:8px;">Welcome to ${planLabel}</h2>
        <p>Thanks for your purchase via Whop!</p>
        <div style="background:#111114;border:1px solid #333;border-radius:8px;padding:16px;margin:20px 0;">
          <p style="color:#888;margin:0 0 4px;font-size:12px;">YOUR LICENSE KEY</p>
          <p style="color:#ffffff;font-size:20px;font-weight:bold;margin:0;letter-spacing:1px;">${key}</p>
        </div>
        <p style="color:#666;font-size:13px;">Use this key on the Sky dashboard to activate your access.</p>
      </div>
    `
    );

    return res.status(200).json({ success: true, licenseKey: key, sessionToken, plan, emailSent });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to verify Whop purchase' });
  }
}
