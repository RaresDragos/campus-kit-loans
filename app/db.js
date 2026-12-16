/**
 * db.js - Data access layer.
 *
 * Two modes:
 *  1. AWS mode   (LOANS_TABLE is set): reads/writes Amazon DynamoDB.
 *     Credentials are NOT stored in code. The AWS SDK automatically picks up
 *     temporary credentials from the EC2 instance's IAM role.
 *  2. Local mode (LOANS_TABLE not set): keeps data in memory so the
 *     app can be tried on a laptop without an AWS account.
 */
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  ScanCommand,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
} = require('@aws-sdk/lib-dynamodb');

const TABLE = process.env.LOANS_TABLE;             // e.g. "EquipmentLoans"
const AUDIT_TABLE = process.env.AUDIT_TABLE;       // e.g. "LoanAudit" (written by Lambda)
const REGION = process.env.AWS_REGION || 'eu-west-2';

const useDynamo = Boolean(TABLE);

// ---------------------------------------------------------------------------
// AWS mode: DynamoDB
// ---------------------------------------------------------------------------
const doc = useDynamo
  ? DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }))
  : null;

const dynamoStore = {
  // READ all (Scan is fine for a small table; see README trade-offs)
  async list() {
    const out = await doc.send(new ScanCommand({ TableName: TABLE }));
    return out.Items || [];
  },

  // READ one
  async get(id) {
    const out = await doc.send(new GetCommand({ TableName: TABLE, Key: { id } }));
    return out.Item || null;
  },

  // CREATE
  async create(item) {
    await doc.send(new PutCommand({
      TableName: TABLE,
      Item: item,
      ConditionExpression: 'attribute_not_exists(id)', // never overwrite
    }));
    return item;
  },

  // UPDATE (only if the record exists)
  async update(id, fields) {
    try {
      const out = await doc.send(new UpdateCommand({
        TableName: TABLE,
        Key: { id },
        UpdateExpression:
          'SET studentName = :n, studentId = :sid, email = :e, equipment = :eq, ' +
          'borrowDate = :b, returnDate = :r, #st = :st, notes = :no, updatedAt = :u',
        ExpressionAttributeNames: { '#st': 'status' }, // "status" is a DynamoDB reserved word
        ExpressionAttributeValues: {
          ':n': fields.studentName,
          ':sid': fields.studentId,
          ':e': fields.email,
          ':eq': fields.equipment,
          ':b': fields.borrowDate,
          ':r': fields.returnDate,
          ':st': fields.status,
          ':no': fields.notes,
          ':u': fields.updatedAt,
        },
        ConditionExpression: 'attribute_exists(id)',
        ReturnValues: 'ALL_NEW',
      }));
      return out.Attributes;
    } catch (err) {
      if (err.name === 'ConditionalCheckFailedException') return null;
      throw err;
    }
  },

  // DELETE (only if the record exists)
  async remove(id) {
    try {
      await doc.send(new DeleteCommand({
        TableName: TABLE,
        Key: { id },
        ConditionExpression: 'attribute_exists(id)',
      }));
      return true;
    } catch (err) {
      if (err.name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  },

  // Activity log written by the Lambda function (DynamoDB Stream -> Lambda)
  async activity() {
    if (!AUDIT_TABLE) return [];
    const out = await doc.send(new ScanCommand({ TableName: AUDIT_TABLE }));
    return out.Items || [];
  },
};

// ---------------------------------------------------------------------------
// Local mode: in-memory (for testing on a laptop only)
// ---------------------------------------------------------------------------
const memory = new Map();
const memoryLog = [];
const log = (action, item) =>
  memoryLog.push({
    auditId: `${Date.now()}-${Math.random()}`,
    action,
    loanId: item.id,
    studentName: item.studentName,
    equipment: item.equipment,
    status: item.status,
    timestamp: new Date().toISOString(),
  });

const memoryStore = {
  async list() { return [...memory.values()]; },
  async get(id) { return memory.get(id) || null; },
  async create(item) { memory.set(item.id, item); log('INSERT', item); return item; },
  async update(id, fields) {
    if (!memory.has(id)) return null;
    const item = { ...memory.get(id), ...fields };
    memory.set(id, item);
    log('MODIFY', item);
    return item;
  },
  async remove(id) {
    const item = memory.get(id);
    if (!item) return false;
    memory.delete(id);
    log('REMOVE', item);
    return true;
  },
  async activity() { return memoryLog; },
};

module.exports = useDynamo ? dynamoStore : memoryStore;
module.exports.isAws = useDynamo;
module.exports.mode = useDynamo ? `DynamoDB (${TABLE}, ${REGION})` : 'In-memory (local test mode)';
