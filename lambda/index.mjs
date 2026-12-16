/**
 * Lambda function: loan-audit-logger
 *
 * Trigger: DynamoDB Stream on the "EquipmentLoans" table.
 * Every time a loan is created, updated (e.g. marked returned) or deleted,
 * DynamoDB sends an event to this function. The function writes one audit
 * record into the "LoanAudit" table, so staff have a history of who had which kit.
 *
 * Why Lambda: this is event-driven work. It only runs when data changes,
 * costs nothing while idle, and keeps auditing separate from the web server.
 *
 * Runtime: Node.js 20.x (the AWS SDK v3 is already included in the runtime).
 * Environment variable: AUDIT_TABLE = LoanAudit
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const AUDIT_TABLE = process.env.AUDIT_TABLE || 'LoanAudit';
const RETENTION_DAYS = 90; // data retention: audit entries auto-expire (DynamoDB TTL)

export const handler = async (event) => {
  for (const record of event.Records) {
    // INSERT = created, MODIFY = updated, REMOVE = deleted
    const action = record.eventName;
    const image = record.dynamodb.NewImage || record.dynamodb.OldImage;
    const loan = unmarshall(image);

    const auditEntry = {
      auditId: record.eventID,                         // unique per stream event
      action,
      loanId: loan.id,
      equipment: loan.equipment,
      studentName: loan.studentName,                   // no email or student ID: data minimisation
      status: loan.status,
      timestamp: new Date().toISOString(),
      expiresAt: Math.floor(Date.now() / 1000) + RETENTION_DAYS * 24 * 60 * 60,
    };

    await doc.send(new PutCommand({ TableName: AUDIT_TABLE, Item: auditEntry }));
    console.log(`Logged ${action} for loan ${loan.id} (${loan.equipment})`); // visible in CloudWatch Logs
  }
  return { processed: event.Records.length };
};
