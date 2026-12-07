import { isRepeatCadence } from "../runtime/offers/repeat-cadence.js";
import {
  createPostReplyOfferService,
  type PostReplyOfferService,
} from "../runtime/offers/post-reply-offer-service.js";
import { createRepeatTask } from "../runtime/offers/create-repeat-task.js";
import { readPostReplyTurnFacts } from "../runtime/offers/post-reply-turn-facts.js";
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
 * already counted as shown. Never while that chat has a turn running.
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
    // Not `turnController.isBusy`: the desktop asks on the turn's end frame,
    // which can arrive before the controller lets go of the session. The
    // saved transcript answers instead: a new turn starts with a user row,
    // so "the last row is the model's reply" already means none is running.
    const offer = serviceFor(ctx.runtime).next({ chatId: session.id, session, busy: false });
    sendJson(res, 200, { offer });
  };
}

/**
 * `POST /api/offers/post-reply/answer` with `{ offer, answer, sessionId?,
 * cadence? }`. `answer` is `accept`, `no_thanks` (never offered again)
 * or `later`. Accepting `repeat_task` creates the scheduled task from the
 * chat's last request and answers `{ task }`; accepting
 * `connect_channel` records nothing here: the desktop opens its own
 * Telegram setup.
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
    if (answer === "no_thanks") {
      sendJson(res, 200, { ok: serviceFor(ctx.runtime).decline(offer) });
      return;
    }
    if (answer === "later" || offer === "connect_channel") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (!isRepeatCadence(body.cadence)) {
      sendError(res, 400, openaiError('cadence must be "daily", "weekdays" or "weekly"', "invalid_request_error", "cadence"));
      return;
    }
    if (!ctx.runtime.config.tasks.enabled) {
      sendError(res, 404, openaiError("tasks subsystem disabled"));
      return;
    }
    const session = typeof body.sessionId === "string" ? ctx.runtime.sessionStore.load(body.sessionId) : null;
    // The request comes from the saved chat, never from the client's copy.
    const request = session ? readPostReplyTurnFacts(session).request.trim() : "";
    if (!session || request.length === 0) {
      sendError(res, 404, openaiError("no request to repeat in that chat", "invalid_request_error", "sessionId"));
      return;
    }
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
          cadence: body.cadence,
          workingDir: session.workingDir,
          notifyTelegram: isTelegramPaired(ctx.runtime),
          origin: "http",
        },
      );
      sendJson(res, 200, {
        ok: true,
        task: { id: task.id, scheduledFor: task.scheduledFor, cadence: body.cadence, notify: task.notify },
      });
    } catch (err) {
      if (err instanceof TaskValidationError) {
        sendError(res, 400, openaiError(err.message, "invalid_request_error", err.field));
        return;
      }
      throw err;
    }
  };
}
