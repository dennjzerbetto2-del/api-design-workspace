import { parentPort, workerData } from 'node:worker_threads';
import { review } from './review.js';
parentPort.postMessage(review(workerData.text, workerData.previous));
