// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderPrompt } from "./FolderPrompt";

afterEach(cleanup);

const props = {
  width: 60,
  dirs: ["/home/me/Downloads", "/mnt/media"],
  active: "/home/me/Downloads",
  onActivate: vi.fn(),
  onAdd: vi.fn(),
  onRemove: vi.fn(),
  onCancel: vi.fn(),
};

describe("FolderPrompt", () => {
  it("moves its cursor and activates the selected folder on enter", () => {
    const onActivate = vi.fn();
    const view = render(<FolderPrompt {...props} onActivate={onActivate} />);

    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(onActivate).toHaveBeenCalledWith("/mnt/media");
    expect(view.getByText("+ add new folder…")).toBeTruthy();
  });

  it("opens the add row with a and submits its value", () => {
    const onAdd = vi.fn();
    const view = render(<FolderPrompt {...props} onAdd={onAdd} />);

    fireEvent.keyDown(window, { key: "a" });
    const input = view.getByPlaceholderText("~/Downloads/torlink");
    fireEvent.change(input, { target: { value: "/mnt/new" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onAdd).toHaveBeenCalledWith("/mnt/new");
  });

  it("clears a cancelled add draft before the next add", () => {
    const view = render(<FolderPrompt {...props} />);

    fireEvent.keyDown(window, { key: "a" });
    const input = view.getByPlaceholderText("~/Downloads/torlink");
    fireEvent.change(input, { target: { value: "/mnt/stale" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(window, { key: "a" });

    expect(view.getByPlaceholderText("~/Downloads/torlink")).toHaveProperty("value", "");
  });

  it("clears a submitted add draft before the next add", () => {
    const onAdd = vi.fn();
    const view = render(<FolderPrompt {...props} onAdd={onAdd} />);

    fireEvent.keyDown(window, { key: "a" });
    let input = view.getByPlaceholderText("~/Downloads/torlink");
    fireEvent.change(input, { target: { value: "/mnt/used" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(window, { key: "a" });
    input = view.getByPlaceholderText("~/Downloads/torlink");

    expect(onAdd).toHaveBeenCalledWith("/mnt/used");
    expect(input).toHaveProperty("value", "");
  });

  it("preserves the selected row when a refused removal rerenders unchanged dirs", () => {
    const onActivate = vi.fn();
    const onRemove = vi.fn();
    const view = render(<FolderPrompt {...props} onActivate={onActivate} onRemove={onRemove} />);

    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: "d" });
    view.rerender(<FolderPrompt {...props} onActivate={onActivate} onRemove={onRemove} dirs={[...props.dirs]} />);
    fireEvent.keyDown(window, { key: "Enter" });

    expect(onRemove).toHaveBeenCalledWith("/mnt/media");
    expect(onActivate).toHaveBeenCalledWith("/mnt/media");
  });

  it("removes the selected folder and handles both escape paths", () => {
    const onRemove = vi.fn();
    const onCancel = vi.fn();
    const view = render(<FolderPrompt {...props} onRemove={onRemove} onCancel={onCancel} />);

    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: "d" });
    expect(onRemove).toHaveBeenCalledWith("/mnt/media");

    fireEvent.keyDown(window, { key: "a" });
    fireEvent.keyDown(view.getByPlaceholderText("~/Downloads/torlink"), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    expect(view.getByText("+ add new folder…")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("selects remembered folders locally before confirming a download target", () => {
    const onActivate = vi.fn();
    const onConfirm = vi.fn();
    const onRemove = vi.fn();
    const view = render(<FolderPrompt
      {...props}
      mode="download-confirm"
      onActivate={onActivate}
      onConfirm={onConfirm}
      onRemove={onRemove}
    />);

    expect(view.container.querySelector(".prompt-body > .accent")?.textContent).toContain("/home/me/Downloads");

    fireEvent.click(view.getByRole("button", { name: "/mnt/media" }));
    fireEvent.keyDown(window, { key: "d" });

    expect(onActivate).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "confirm" }));

    expect(onConfirm).toHaveBeenCalledWith("/mnt/media");
  });

  it("adds a typed confirmation folder without confirming until the confirm action", () => {
    const onAdd = vi.fn();
    const onConfirm = vi.fn();
    const view = render(<FolderPrompt
      {...props}
      mode="download-confirm"
      onAdd={onAdd}
      onConfirm={onConfirm}
    />);

    fireEvent.click(view.getByRole("button", { name: /add new folder/ }));
    fireEvent.change(view.getByLabelText("Add download folder"), { target: { value: "/mnt/new" } });
    fireEvent.click(view.getByRole("button", { name: "add" }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "confirm" }));

    expect(onConfirm).toHaveBeenCalledWith("/mnt/new");
  });
});
