import { readFileSync } from 'node:fs';

export default function configureModel(pi) {
  const config = JSON.parse(process.env.SHOP_ADVISOR_NATIVE_MODEL);
  const { apiKey } = JSON.parse(readFileSync(config.path, 'utf8'));
  pi.registerProvider('shop-advisor', {
    ...config.provider,
    apiKey: (apiKey || 'local').replace(/\$/g, () => '$$').replace(/^!/, () => '$!'),
  });
}
