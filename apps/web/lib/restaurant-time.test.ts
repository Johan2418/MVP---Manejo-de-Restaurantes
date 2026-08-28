import { describe, expect, test } from "vitest";
import { reservationDateKey, reservationTimeLabel } from "./restaurant-time";

describe("restaurant time", () => {
  test("formats UTC instants in the persisted restaurant timezone", () => {
    const instant = "2031-08-21T00:30:00.000Z";

    expect(reservationTimeLabel(instant, "America/Guayaquil")).toBe("19:30");
    expect(reservationDateKey(instant, "America/Guayaquil")).toBe("2031-08-20");
  });
});
