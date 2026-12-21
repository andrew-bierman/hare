/** A Durable Object's tagged-template SQL, as `this.sql` on an Agent. */
export type Sql = <T>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]
