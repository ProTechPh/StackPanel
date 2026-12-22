import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge, EmptyState, Spinner } from "./ui";

describe("Badge", () => {
  it("renders its children", () => {
    render(<Badge tone="green">active</Badge>);
    expect(screen.getByText("active")).toBeInTheDocument();
  });
});

describe("EmptyState", () => {
  it("renders the title and subtitle", () => {
    render(<EmptyState icon="globe" title="No websites yet" sub="Create your first website." />);
    expect(screen.getByText("No websites yet")).toBeInTheDocument();
    expect(screen.getByText("Create your first website.")).toBeInTheDocument();
  });
});

describe("Spinner", () => {
  it("is decorative for assistive tech", () => {
    const { container } = render(<Spinner />);
    expect(container.querySelector("span")?.getAttribute("aria-hidden")).not.toBeNull();
  });
});
