import {
  TEAM_DESCRIPTION_MAX,
  TEAM_EVENTS,
  TEAM_NAME_MAX,
  teamDescription,
  teamFilter,
  teamIds,
  teamMemberEventPayload,
  teamName,
} from "../index.ts";

const uuid = "0193b3a0-7c2e-7000-8000-000000000001";

describe("the teams contract", () => {
  it("trims names and keeps them within their bounds", () => {
    expect(teamName.parse("  Editors ")).toBe("Editors");
    expect(teamName.safeParse("   ").success).toBe(false);
    expect(teamName.safeParse("x".repeat(TEAM_NAME_MAX + 1)).success).toBe(
      false,
    );
    expect(teamName.safeParse("a\u0000b").success).toBe(false);
    expect(
      teamDescription.safeParse("x".repeat(TEAM_DESCRIPTION_MAX + 1)).success,
    ).toBe(false);
  });

  it("refuses unknown filter fields and more than 500 ids", () => {
    expect(teamFilter.safeParse({ workspace: uuid }).success).toBe(true);
    expect(teamFilter.safeParse({ archived: true }).success).toBe(false);
    expect(teamIds.safeParse([]).success).toBe(false);
    expect(teamIds.safeParse(Array(501).fill(uuid)).success).toBe(false);
  });

  it("accepts an event payload from a newer core", () => {
    const payload = { teamId: uuid, userId: uuid, isLead: false, extra: 1 };
    expect(teamMemberEventPayload.parse(payload)).toEqual({
      teamId: uuid,
      userId: uuid,
      isLead: false,
    });
  });

  it("names every event under teams", () => {
    for (const name of Object.values(TEAM_EVENTS)) {
      expect(name).toMatch(/^teams\.(team|member|workspace)\.[a-z]+$/);
    }
  });
});
