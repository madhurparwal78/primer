import { describe, expect, it } from "vitest";
import { groundLesson } from "@/lib/lesson";

// The banned sentences are grounded in src, so only BANNED can remove them.
const src = "Collect values over time. Fit the trend. Plot the result. A time series is a sequence of values recorded over time. It is crucial to the landscape of trends. Stationary series keep a steady mean. Seasonality repeats at fixed intervals. Trend is a long-run direction.";

describe("groundLesson BANNED filter", () => {
  it("drops banned-word sentences and points, keeps the rest", () => {
    const l = groundLesson({
      index: 0,
      what: "A time series is a sequence of values recorded over time. It is crucial to the landscape of trends.",
      steps: ["Collect values over time.", "Fit the trend.", "Plot the result.", "Crucial: unleash the trend."],
      keyPoints: ["Stationary series keep a steady mean.", "Seasonality repeats at fixed intervals.", "Trend is crucial to the landscape."],
    }, src, "Time series");
    expect(l?.what).toBe("A time series is a sequence of values recorded over time.");
    expect(l?.steps).toEqual(["Collect values over time.", "Fit the trend.", "Plot the result."]);
    expect(l?.keyPoints).toEqual(["Stationary series keep a steady mean.", "Seasonality repeats at fixed intervals."]);
  });
});
