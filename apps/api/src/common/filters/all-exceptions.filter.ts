import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";

function prismaErrorCode(exception: unknown): string | undefined {
  if (exception && typeof exception === "object" && "code" in exception) {
    const code = (exception as { code?: unknown }).code;
    if (typeof code === "string" && /^P\d{4}$/.test(code)) {
      return code;
    }
  }
  return undefined;
}

const PRISMA_MESSAGES: Record<string, { status: number; message: string }> = {
  P2002: { status: HttpStatus.CONFLICT, message: "A record with this unique value already exists" },
  P2003: {
    status: HttpStatus.BAD_REQUEST,
    message: "A related record is missing or still referenced",
  },
  P2025: { status: HttpStatus.NOT_FOUND, message: "Record not found" },
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = "Internal Server Error";
    let message = "Internal server error";
    let details: unknown;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === "string") {
        message = body;
      } else if (body && typeof body === "object") {
        const record = body as Record<string, unknown>;
        if (typeof record.error === "string") {
          error = record.error;
        }
        const bodyMessage = record.message;
        if (typeof bodyMessage === "string") {
          message = bodyMessage;
        } else if (Array.isArray(bodyMessage)) {
          message = bodyMessage.map(String).join("; ");
        } else {
          message = exception.message;
        }
        if (record.errors !== undefined) {
          details = record.errors;
        }
      }
    } else {
      const code = prismaErrorCode(exception);
      const mapped = code ? PRISMA_MESSAGES[code] : undefined;
      if (mapped) {
        status = mapped.status;
        message = mapped.message;
        error = status === HttpStatus.CONFLICT ? "Conflict" : "Request Error";
      } else {
        this.logger.error(
          `Unhandled exception on ${request.method} ${request.originalUrl}`,
          exception instanceof Error ? exception.stack : String(exception),
        );
      }
    }

    response.status(status).json({
      statusCode: status,
      error,
      message,
      details,
      path: request.originalUrl,
      timestamp: new Date().toISOString(),
    });
  }
}
