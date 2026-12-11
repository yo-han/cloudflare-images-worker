import { Env } from "./types";

/**
 * A deploy misconfiguration the worker cannot recover from at request time.
 */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export class RateLimiter {
  /**
   * Checks if a request is allowed based on the rate limit.
   * @param {Request} request - The incoming request.
   * @param {Env} env - The environment variables.
   * @returns {Promise<boolean>} Whether the request is allowed.
   * @throws {ConfigurationError} If rate limiting is enabled without a rate limiting binding.
   */
  static async allowRequest(request: Request, env: Env): Promise<boolean> {
    const limiter = env.RATE_LIMITER;
    if (!limiter) {
      throw new ConfigurationError(
        "RATELIMIT_ENABLED is true but no RATE_LIMITER binding is configured",
      );
    }

    const ip = request.headers.get("CF-Connecting-IP");
    if (!ip) {
      console.warn("Unable to determine client IP address");
      return true; // Allow the request if we can't determine the IP
    }

    const { success } = await limiter.limit({
      key: `${env.CACHE_KEY_PREFIX}:${ip}`,
    });
    return success;
  }
}
