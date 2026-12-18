# PI authority QA test fixture

`pi-authority-pilot-qa.zip` contains the 388 precomputed BGE vectors, their
public statutory excerpts and provenance, and the nine passing scenarios.
It has no credentials, private case data, or full corpus shards.

On the machine connected to QA, from `apps/ml-service` in PowerShell:

```powershell
Expand-Archive .\evals\fixtures\pi-authority-pilot-qa.zip .\artifacts\pi-authority-pilot -Force
python .\scripts\validate_pi_authority_pilot.py --qa-env ..\..\.env.qa.local
```

Only NumPy, psycopg, and the pgvector Python adapter are needed to load the
precomputed fixture. Keep the QA connection string in the gitignored env file.
If the database is tunnelled, use the QA RDS hostname and forwarded port with
`hostaddr=127.0.0.1` in the URL. The script commits to a separate QA pilot table
only after all nine pgvector checks pass.
