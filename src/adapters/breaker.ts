/**
 * Disjuntor simples para fontes externas instáveis (ex.: billing não documentado).
 * Depois de `maxFailures` falhas seguidas, a fonte fica desligada por `cooldownMs`.
 */
export class CircuitBreaker {
  readonly #maxFailures: number;
  readonly #cooldownMs: number;
  #failures = 0;
  #openUntilMs = 0;

  /**
   * @param maxFailures - Falhas consecutivas que abrem o disjuntor (padrão 3).
   * @param cooldownMs - Tempo desligado em ms (padrão 30 min).
   */
  constructor(maxFailures = 3, cooldownMs = 30 * 60 * 1000) {
    this.#maxFailures = maxFailures;
    this.#cooldownMs = cooldownMs;
  }

  /** `true` se a fonte pode ser consultada agora. */
  canTry(nowMs: number): boolean {
    return nowMs >= this.#openUntilMs;
  }

  /** Registra sucesso e zera a contagem. */
  success(): void {
    this.#failures = 0;
    this.#openUntilMs = 0;
  }

  /**
   * Registra uma falha.
   *
   * @param nowMs - Instante atual.
   * @returns `true` se esta falha abriu o disjuntor (momento de emitir um único aviso).
   */
  failure(nowMs: number): boolean {
    this.#failures += 1;
    if (this.#failures >= this.#maxFailures && nowMs >= this.#openUntilMs) {
      this.#openUntilMs = nowMs + this.#cooldownMs;
      this.#failures = 0;
      return true;
    }
    return false;
  }
}
