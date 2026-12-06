const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const BLOCKED_OWNER_IDS = new Set(['10542404737', '12010858561']);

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

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { userId, gamepassId } = req.body;
  if (!userId || !gamepassId) return res.status(400).json({ error: 'userId and gamepassId required' });

  const uid = String(userId);
  if (BLOCKED_OWNER_IDS.has(uid)) {
    return res.status(403).json({ owned: false, error: 'Gamepass owner account is not allowed.' });
  }

  const claimKey = `${uid}:${gamepassId}`;
  const alreadyClaimed =
    (await redisCommand('SISMEMBER', 'roblox-used-set', claimKey)) ||
    (await redisCommand('SISMEMBER', 'roblox-used-set', uid));
  if (alreadyClaimed) {
    return res.status(200).json({
      owned: false,
      alreadyClaimed: true,
      error: 'This gamepass has already been used to claim a key. Purchase again to get another key.',
    });
  }

  try {
    const r = await fetch(
      `https://inventory.roblox.com/v1/users/${userId}/items/GamePass/${gamepassId}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!r.ok) return res.status(200).json({ owned: null });
    const d = await r.json();
    return res.status(200).json({ owned: d.data && d.data.length > 0 });
  } catch {
    return res.status(200).json({ owned: null });
  }
}
