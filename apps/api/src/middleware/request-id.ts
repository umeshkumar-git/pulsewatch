import type { Request, Response, NextFunction } from "express";
import { randomBytes } from "crypto";

const REQUEST_ID_HEADER = "x-request-id";
const REQUEST_ID_LENGTH = 20; // 20 bytes = 40 hex chars
const REQUEST_ID_REGEX = /^[a-f0-9]{16,64}$/i;
const MAX_REQUEST_ID_LENGTH = 64;

function generateRequestId(): string {
	return randomBytes(REQUEST_ID_LENGTH).toString("hex");
}

function isValidRequestId(id: string): boolean {
	return (
		typeof id === "string" &&
		id.length <= MAX_REQUEST_ID_LENGTH &&
		REQUEST_ID_REGEX.test(id)
	);
}

declare module "express-serve-static-core" {
	interface Request {
		requestId?: string;
	}
}

export function requestIdMiddleware(
	req: Request,
	res: Response,
	next: NextFunction,
) {
	const incomingRequestId = req.header(REQUEST_ID_HEADER);

	const requestId =
		incomingRequestId && isValidRequestId(incomingRequestId)
			? incomingRequestId
			: generateRequestId();

	req.requestId = requestId;
	res.setHeader(REQUEST_ID_HEADER, requestId);

	next();
}
