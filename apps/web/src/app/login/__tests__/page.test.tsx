import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { replaceMock, loginRequestMock } = vi.hoisted(() => ({
	replaceMock: vi.fn(),
	loginRequestMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		replace: replaceMock,
	}),
}));

vi.mock("@/lib/api", () => ({
	loginRequest: loginRequestMock,
}));

import LoginPage from "../page";

describe("LoginPage", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("renders email and password inputs with required attributes and submit button", () => {
		const { container } = render(<LoginPage />);

		const emailInput = screen.getByPlaceholderText("you@example.com");
		const passwordInput = screen.getByPlaceholderText(
			"Enter your password",
		);
		const submitButton = screen.getByRole("button", { name: "Sign in" });

		expect(emailInput).toBeRequired();
		expect(emailInput).toHaveAttribute("type", "email");
		expect(passwordInput).toBeRequired();
		expect(passwordInput).toHaveAttribute("type", "password");
		expect(submitButton).toBeEnabled();
		expect(container.querySelector("form")).not.toBeNull();
	});

	it("submits credentials, shows loading state, prevents duplicate submissions, and redirects to /dashboard", async () => {
		const user = userEvent.setup();
		let resolveLogin!: () => void;
		loginRequestMock.mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					resolveLogin = resolve;
				}),
		);

		render(<LoginPage />);

		await user.type(
			screen.getByPlaceholderText("you@example.com"),
			"alice@example.com",
		);
		await user.type(
			screen.getByPlaceholderText("Enter your password"),
			"Password123!",
		);

		const submitButton = screen.getByRole("button", { name: "Sign in" });
		await user.click(submitButton);

		expect(
			screen.getByRole("button", { name: "Signing in..." }),
		).toBeDisabled();

		// Clicking again while disabled/loading must not trigger a second call.
		await user.click(screen.getByRole("button", { name: "Signing in..." }));
		expect(loginRequestMock).toHaveBeenCalledTimes(1);
		expect(loginRequestMock).toHaveBeenCalledWith(
			"alice@example.com",
			"Password123!",
		);

		resolveLogin();

		await waitFor(() => {
			expect(replaceMock).toHaveBeenCalledWith("/dashboard");
		});
	});

	it("displays an error alert and re-enables the submit button when login fails", async () => {
		const user = userEvent.setup();
		loginRequestMock.mockRejectedValueOnce(
			new Error("Invalid email or password"),
		);

		render(<LoginPage />);

		await user.type(
			screen.getByPlaceholderText("you@example.com"),
			"alice@example.com",
		);
		await user.type(
			screen.getByPlaceholderText("Enter your password"),
			"wrong-pass",
		);
		await user.click(screen.getByRole("button", { name: "Sign in" }));

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Invalid email or password");
		expect(replaceMock).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
	});
});
