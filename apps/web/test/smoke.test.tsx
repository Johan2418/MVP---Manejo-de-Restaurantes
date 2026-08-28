import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

function PilotSmoke() {
  return <main>Reservas listas</main>;
}

test("renders the web test environment", () => {
  render(<PilotSmoke />);

  expect(screen.getByText("Reservas listas")).toBeInTheDocument();
});
