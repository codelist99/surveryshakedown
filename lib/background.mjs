import { waitUntil } from '@vercel/functions';

const clean = value => String(value ?? '').trim();

function safeMessage(error) {
  return clean(error?.message)
    .slice(0, 200)
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\b\d{6,}\b/g, '[redacted-number]');
}

export function runAfterResponse(operation, task) {
  const work = Promise.resolve()
    .then(task)
    .catch(error => {
      console.warn('survey_background_task_failed', JSON.stringify({
        operation: clean(operation),
        message: safeMessage(error)
      }));
    });

  try {
    waitUntil(work);
  } catch {
    // The local preview server has no Vercel request context. The promise still
    // runs in the current process; production uses waitUntil for reliable work.
    void work;
  }
}
