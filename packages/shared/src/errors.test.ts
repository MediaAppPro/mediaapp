import { appError } from "./errors.ts";

describe("appError", () => {
  it("returns the code with empty params by default", () => {
    expect(appError("error.asset.not_found")).toEqual({
      code: "error.asset.not_found",
      params: {},
    });
  });

  it("keeps the given params", () => {
    expect(appError("error.asset.not_found", { id: "a1" }).params).toEqual({
      id: "a1",
    });
  });
});
