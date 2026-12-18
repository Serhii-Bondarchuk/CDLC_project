import { describe, expect, it } from "vitest";
import { getRegisteredModels, registerModel } from "./models";

function fakeModel(modelName: string) {
  return { modelName, init: async () => undefined };
}

describe("model registry", () => {
  it("returns the model it registers", () => {
    const model = fakeModel("RegistryReturn");
    expect(registerModel(model)).toBe(model);
  });

  it("lists registered models and keeps one entry per model name", () => {
    const first = fakeModel("RegistryIdempotent");
    const second = fakeModel("RegistryIdempotent");
    registerModel(first);
    registerModel(second);

    const matches = getRegisteredModels().filter((m) => m.modelName === "RegistryIdempotent");
    expect(matches).toEqual([second]);
  });
});
