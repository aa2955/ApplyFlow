import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App", () => {
  it("shows the ApplyFlow welcome screen", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { name: "ApplyFlow" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: "Your next opportunity, organized.",
      }),
    ).toBeInTheDocument();
  });
});
