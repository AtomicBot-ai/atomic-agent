import {
  DEFAULT_REPEAT_HOUR,
  isRepeatCadence,
  isRepeatHour,
  type RepeatCadence,
} from "../runtime/offers/repeat-cadence.js";
import {
  createPostReplyOfferService,
  type PostReplyOfferService,
} from "../runtime/offers/post-reply-offer-service.js";
import { createRepeatTask } from "../runtime/offers/create-repeat-task.js";
import { isAnyChannelPaired, isTelegramPaired } from "../runtime/offers/channel-pairing.js";
import type { AgentRuntime } from "../runtime/bootstrap.js";
import { TaskValidationError } from "../tasks/index.js";
import { openaiError } from "./openai-errors.js";
import { readJsonBody, sendError, sendJson, type HttpHandler } from "./request-context.js";

/**
 * ATO-4569 / ATO-4570: the post-reply offers for the desktop. The
 * terminal decides from the same rules and the same file
 * (`runtime/offers/`), so a refusal in one is respected by the other.
 */

const services = new WeakMap<AgentRuntime, PostReplyOfferService>();

/** One service per runtime: "one offer per chat" is remembered for the agent's life. */
function serviceFor(runtime: AgentRuntime): PostReplyOfferService {
  let service = services.get(runtime);
  if (!service) {
    service = createPostReplyOfferService({
      stateDir: () => runtime.config.paths.stateDir,
      tasksEnabled: () => runtime.config.tasks.enabled,
      channelConnected: () => isAnyChannelPaired(runtime),
      telegramPaired: () => isTelegramPaired(runtime),
    });
    services.set(runtime, service);
  }
  return service;
}

async function readBody(req: Parameters<HttpHandler>[0]): Promise<Record<string, unknown> | string> {
  try {
    return await readJsonBody<Record<string, unknown>>(req);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * `POST /api/offers/post-reply` with `{ sessionId }`, after a reply ended
 * answers `{ offer }`, the one offer to show or null. A returned offer is
 * already counted as shown. Never while that chat has a turn running:
 * then it answers `{ offer: null, busy: true }` and counts nothing, so the
 * caller may ask once more when the turn has let go.
 */
export function createPostReplyOfferNextHandler(): HttpHandler {
  return async (req, res, ctx) => {
    const body = await readBody(req);
    if (typeof body === "string") {
      sendError(res, 400, openaiError(`Invalid JSON: ${body}`));
      return;
    }
    if (typeof body.sessionId !== "string" || body.sessionId.length === 0) {
      sendError(res, 400, openaiError("sessionId is required", "invalid_request_error", "sessionId"));
      return;
    }
    const session = ctx.runtime.sessionStore.load(body.sessionId);
    if (!session) {
      sendError(res, 404, openaiError("session not found", "invalid_request_error", "sessionId"));
      return;
    }
    if (ctx.runtime.turnController.isBusy(session.id)) {
      sendJson(res, 200, { offer: null, busy: true });
      return;
    }
    const offer = serviceFor(ctx.runtime).next({ chatId: session.id, session, busy: false });
    sendJson(res, 200, { offer });
  };
}

/**
 * `POST /api/offers/post-reply/answer` with `{ offer, answer, sessionId,
 * cadence?, hour? }`. `answer` is `accept`, `no_thanks` (never offered
 * again) or `later`. Only an answer to the offer this agent showed in that
 * chat is taken (409 otherwise; a `no_thanks` it has no record of is still
 * kept), and only the first: a repeated answer
 * gets the first one's reply, so a double click never makes two tasks.
 * Accepting `repeat_task` creates the scheduled task from the request the
 * offer was shown for, at `hour`:00 local time (9 when absent), and
 * answers `{ task }`; accepting `connect_channel` records nothing here:
 * the desktop opens its own Telegram setup.
 */
export function createPostReplyOfferAnswerHandler(): HttpHandler {
  return async (req, res, ctx) => {
    const body = await readBody(req);
    if (typeof body === "string") {
      sendError(res, 400, openaiError(`Invalid JSON: ${body}`));
      return;
    }
    const offer = body.offer;
    const answer = body.answer;
    if (offer !== "repeat_task" && offer !== "connect_channel") {
      sendError(res, 400, openaiError('offer must be "repeat_task" or "connect_channel"', "invalid_request_error", "offer"));
      return;
    }
    if (answer !== "accept" && answer !== "no_thanks" && answer !== "later") {
      sendError(res, 400, openaiError('answer must be "accept", "no_thanks" or "later"', "invalid_request_error", "answer"));
      return;
    }
    if (typeof body.sessionId !== "string" || body.sessionId.length === 0) {
      sendError(res, 400, openaiError("sessionId is required", "invalid_request_error", "sessionId"));
      return;
    }
    const accepting = answer === "accept" && offer === "repeat_task";
    if (accepting && !isRepeatCadence(body.cadence)) {
      sendError(res, 400, openaiError('cadence must be "daily", "weekdays" or "weekly"', "invalid_request_error", "cadence"));
      return;
    }
    if (accepting && body.hour !== undefined && !isRepeatHour(body.hour)) {
      sendError(res, 400, openaiError("hour must be a whole number from 0 to 23", "invalid_request_error", "hour"));
      return;
    }
    const service = serviceFor(ctx.runtime);
    const shown = service.pending(body.sessionId);
    // "No thanks" only stops offers, so it is kept even when this agent
    // has no record of showing one (it restarted since): losing it would
    // offer again what the person turned down.
    if (shown === null && answer === "no_thanks") {
      sendJson(res, 200, { ok: service.decline(offer) });
      return;
    }
    if (shown === null || shown.offer.kind !== offer) {
      sendError(res, 409, openaiError("no such offer was shown in that chat", "invalid_request_error", "offer"));
      return;
    }
    if (shown.outcome !== null) {
      if (shown.outcome.answer !== answer) {
        sendError(res, 409, openaiError(`that offer was already answered (${shown.outcome.answer})`, "invalid_request_error", "answer"));
        return;
      }
      sendJson(res, 200, shown.outcome.result ?? { ok: true });
      return;
    }
    if (answer === "no_thanks") {
      const reply = { ok: service.decline(offer) };
      service.settle(body.sessionId, { answer, result: reply });
      sendJson(res, 200, reply);
      return;
    }
    if (!accepting) {
      service.settle(body.sessionId, { answer, result: { ok: true } });
      sendJson(res, 200, { ok: true });
      return;
    }
    if (!ctx.runtime.config.tasks.enabled) {
      sendError(res, 404, openaiError("tasks subsystem disabled"));
      return;
    }
    const session = ctx.runtime.sessionStore.load(body.sessionId);
    // The request the offer was shown for, never the client's copy.
    const request = shown.offer.request ?? "";
    if (!session || request.length === 0) {
      sendError(res, 404, openaiError("no request to repeat in that chat", "invalid_request_error", "sessionId"));
      return;
    }
    // Checked above: an accept without a valid cadence never gets here.
    const cadence = body.cadence as RepeatCadence;
    const hour = isRepeatHour(body.hour) ? body.hour : DEFAULT_REPEAT_HOUR;
    try {
      const task = createRepeatTask(
        {
          taskRunner: ctx.runtime.taskRunner,
          createSession: (input) => ctx.runtime.createSession(input),
          saveSession: (state) => ctx.runtime.sessionStore.save(state),
          deleteSession: (id) => ctx.runtime.sessionStore.delete(id),
        },
        {
          request,
          cadence,
          hour,
          workingDir: session.workingDir,
          notifyTelegram: isTelegramPaired(ctx.runtime),
          origin: "http",
        },
      );
      const reply = {
        ok: true,
        task: { id: task.id, scheduledFor: task.scheduledFor, cadence, hour, notify: task.notify },
      };
      service.settle(body.sessionId, { answer, result: reply });
      sendJson(res, 200, reply);
    } catch (err) {
      if (err instanceof TaskValidationError) {
        sendError(res, 400, openaiError(err.message, "invalid_request_error", err.field));
        return;
      }
      throw err;
    }
  };
}
