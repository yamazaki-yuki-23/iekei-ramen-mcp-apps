import { handleFeedback } from "../../server/lib/feedback-endpoint";
import { SignInGate } from "../../server/lib/sign-in-gate";

/*
 * 連打止めは本物と同じ数え方（接続元ごとに 3 件）を手元で持つ。1 日の上限は本物の SignInGate を、
 * 保存だけ手元の Map にして使う。
 */
const counts = new Map<string, number>();
const saved = new Map<string, unknown>();
const gate = new SignInGate({
  storage: {
    get: async (key: string) => saved.get(key),
    put: async (key: string, value: unknown) => void saved.set(key, value),
  } as never,
});
const SIGN_IN_GATE = {
  idFromName: (name: string) => name,
  get: () => ({ fetch: (url: string) => gate.fetch(new Request(url)) }),
} as unknown as DurableObjectNamespace;

export default {
  fetch(request: Request, env: { VISITS: D1Database }) {
    return handleFeedback(request, {
      ...env,
      SIGN_IN_GATE,
      FEEDBACK_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          return { success: count <= 3 };
        },
      },
    });
  },
};
