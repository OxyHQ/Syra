import { sendAudioUpload } from '@syra.fm/sdk/upload';
import { audioUploadTargetSchema } from '@syra/shared-types';

export async function uploadBlob(address: string, target: string): Promise<boolean> {
  const parsed = audioUploadTargetSchema.parse(JSON.parse(target));
  if (!address.startsWith('blob:') || new URL(parsed.url).protocol !== 'https:') return false;
  await sendAudioUpload(
    parsed,
    { uri: address },
    {
      fetch: (url, init) => fetch(url, { ...init, credentials: 'omit', redirect: 'error' }),
    },
  );
  return true;
}
