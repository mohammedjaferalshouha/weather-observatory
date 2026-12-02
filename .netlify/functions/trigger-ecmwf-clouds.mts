declare const Netlify: {
  env: {
    get(key: string): string | undefined;
  };
};

const WORKFLOW_DISPATCH_URL =
  'https://api.github.com/repos/mohammedjaferalshouha/weather-observatory/actions/workflows/ecmwf-clouds.yml/dispatches';

export default async (req: Request): Promise<void> => {
  const token = Netlify.env.get('GITHUB_WORKFLOW_TOKEN');
  if (!token) {
    console.error('GITHUB_WORKFLOW_TOKEN is not configured');
    return;
  }

  let nextRun = '';
  try {
    const body = (await req.json()) as { next_run?: string };
    nextRun = body.next_run ?? '';
  } catch {
    // Ignore missing/non-JSON body
  }

  const res = await fetch(WORKFLOW_DISPATCH_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'weather-observatory-netlify-scheduler',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref: 'main' }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub dispatch failed (${res.status}): ${text}`);
  }

  console.log('Dispatched ecmwf-clouds.yml successfully', { next_run: nextRun });
};

export const config = {
  schedule: '25 */3 * * *',
};
