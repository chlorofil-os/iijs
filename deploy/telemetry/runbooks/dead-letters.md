# Runbook: dead letters above zero

Alert: `CalcDeadLetters`. A job exhausted its retries (or failed validation) and moved to its dead-letter queue `<queue>.dead` (AP-08). Dead-letter queues have no worker; operations redrive them.

## Check

1. Which queue: the `queue` label of the alert.
2. Worker logs for that queue around the time of the move: the last error of the job (payloads hold ids only, never PII).
3. Is the cause gone (provider back, defect fixed)? Do not redrive into the same failure.

## Act

- Transient cause, now gone: redrive the jobs of `<queue>.dead` back to `<queue>`; handlers are idempotent.
- Defect: report it with the queue, the job id and the error; leave the job in the dead-letter queue until a fix is released.
- Invalid payload: the producer is at fault; report it, then delete the job once its effect is handled by hand.

## Close

`calc_queue_depth` of the dead-letter queue is 0 again, and the cause is recorded.
