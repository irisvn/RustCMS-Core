// A local debug server's 500 (ADR 0048): the error page shows its details
// and copies them as Markdown, for an issue or an AI assistant.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ApiError, debugMarkdown } from "@/api/client";
import { ErrorState } from "@/components/states";

const debug = {
  type: "blog::StoreDown",
  message: "the store is down",
  location: "src/http/posts.rs:42",
  causes: ["connection refused"],
  panic: false,
};

describe("debug details on the error page", () => {
  it("copies the details as Markdown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<ErrorState error={new ApiError(500, { message: "Server error.", code: "internal_error", debug })} />);
    expect(screen.getByText("connection refused")).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy as Markdown" })));
    expect(writeText).toHaveBeenCalledWith(debugMarkdown(debug, 500));
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("shows the text to copy by hand without a clipboard, or when it refuses", async () => {
    for (const clipboard of [undefined, { writeText: vi.fn().mockRejectedValue(new Error("denied")) }]) {
      Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
      const { unmount } = render(<ErrorState error={new ApiError(500, { message: "Server error.", code: "internal_error", debug })} />);
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy as Markdown" })));
      expect(screen.getByRole("button", { name: "Copy failed: select the text below" })).toBeInTheDocument();
      expect(screen.getByRole("textbox")).toHaveValue(debugMarkdown(debug, 500));
      unmount();
    }
  });

  it("has no button without details", () => {
    render(<ErrorState error={new ApiError(500, { message: "Server error.", code: "internal_error" })} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("writes the type, location, status and causes", () => {
    expect(debugMarkdown({ ...debug, panic: true }, 500)).toBe(
      "# blog::StoreDown\n\nthe store is down\n\n- Location: `src/http/posts.rs:42`\n- Status: 500 (a panic)\n\n## Caused by\n\n1. connection refused\n",
    );
    expect(debugMarkdown({ ...debug, location: null, causes: [] }, 500)).not.toContain("Location");
  });
});
