import * as tf from '@tensorflow/tfjs';

// Basic, deterministic risk scorer using lightweight math and tfjs available
export function scoreRisk({ hardness, moisture, temp }) {
  const h = (Number(hardness) - 120) / 40;
  const dry = Math.max(0, 15 - Number(moisture));
  const wet = Math.max(0, Number(moisture) - 35);
  const mDev = Math.max(dry/10, wet/10);
  const t = Math.abs((Number(temp) - 25) / 10);

  const logit = 1.5*h + 1.2*mDev + 0.5*t;
  // Use tfjs so the import is meaningful and backend is initialized
  const prob = tf.tidy(() => tf.sigmoid(tf.scalar(logit)).dataSync()[0]);

  let label = 'Low';
  if (prob > 0.7) label = 'High';
  else if (prob > 0.4) label = 'Medium';

  let hint = 'rest';
  if (label === 'Low') hint = 'play';
  else if (dry > 0) hint = 'water';
  else if (wet > 0) hint = 'rest';
  else if (Number(hardness) > 150) hint = 'roll';

  return { prob, label, hint };
}


