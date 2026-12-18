import { apiFetch } from './api.ts';

async function fileToCompressedDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
      img.onload = () => {
        const maxSide = 720;
        let width = img.width;
        let height = img.height;
        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const out = canvas.toDataURL('image/jpeg', 0.85);
        resolve(out);
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export async function uploadDrinkImageFile(file: File): Promise<string> {
  const dataUrl = await fileToCompressedDataUrl(file);
  const res = await apiFetch<{ imageUrl: string }>('/api/inventory/upload-image', {
    method: 'POST',
    body: JSON.stringify({ dataUrl }),
  });
  return res.imageUrl;
}
