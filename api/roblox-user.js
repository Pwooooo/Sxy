export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { username } = req.body;
  if (!username) {
    return res.status(400).json({ error: 'Username is required' });
  }

  const BLOCKED_USERNAMES = new Set(['jasperizen', 'flawedbysky']);
  const BLOCKED_IDS = new Set([10542404737, 12010858561]);

  if (BLOCKED_USERNAMES.has(username.trim().toLowerCase())) {
    return res.status(403).json({ error: 'Gamepass owner account is not allowed.' });
  }

  try {
    const robloxRes = await fetch('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usernames: [username] })
    });
    const data = await robloxRes.json();
    if (data?.data?.[0] && (BLOCKED_IDS.has(Number(data.data[0].id)) || BLOCKED_USERNAMES.has(data.data[0].name?.toLowerCase()))) {
      return res.status(403).json({ error: 'Gamepass owner account is not allowed.' });
    }
    return res.status(200).json(data);
  } catch (e) {
    return res.status(500).json({ error: 'Failed to check username' });
  }
}
