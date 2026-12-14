import { describe, expect, it } from "vitest";
import { CURRENT_MODEL_IDS, DEFAULT_MODEL, currentModel, withCurrentModel } from "./models";
import config from "../config.json";

const retired = config.models.filter((m) => "retired" in m && m.retired);
const current = config.models.filter((m) => !("retired" in m && m.retired));

describe("the model list", () => {
  it("starts with a current model, which is the default", () => {
    expect(CURRENT_MODEL_IDS.has(DEFAULT_MODEL)).toBe(true);
    expect(config.models[0].id).toBe(DEFAULT_MODEL);
  });

  it("names a current replacement for every retired model", () => {
    for (const m of retired) {
      expect("replaced_by" in m && m.replaced_by, `${m.id} has no replaced_by`).toBeTruthy();
      expect(CURRENT_MODEL_IDS.has(currentModel(m.id)), `${m.id} resolves to a retired model`).toBe(true);
    }
  });

  it("charges every model at Cloudflare's price times the markup, in whole credits", () => {
    // 1 credit = $0.0001, so a rate is dollars per million × 10,000 × markup;
    // every rate should divide evenly by the markup.
    for (const m of config.models) {
      expect(m.credit_per_million_prompt_tokens % config.costs.markup).toBe(0);
      expect(m.credit_per_million_completion_tokens % config.costs.markup).toBe(0);
    }
  });
});

describe("currentModel", () => {
  it("leaves a current model alone", () => {
    for (const m of current) expect(currentModel(m.id)).toBe(m.id);
  });

  it("follows replaced_by to a model that's still served", () => {
    expect(currentModel("@cf/zai-org/glm-5.3-flash")).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1017");
    expect(currentModel("@cf/moonshotai/kimi-k2.7-code")).toBe("@cf/zai-org/glm-5.3");
  });

  it("returns an unknown id as it is", () => {
    expect(currentModel("@cf/nobody/nothing")).toBe("@cf/nobody/nothing");
  });

  it("brings a chat or bot row up to date and leaves a bot on the default alone", () => {
    expect(withCurrentModel({ id: "c", model: "@cf/zai-org/glm-5.3-flash" }).model).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1017");
    expect(withCurrentModel({ id: "b", model: null }).model).toBeNull();
  });
});
