/**
 * Locus MCP Client Implementation
 * Based on Model Context Protocol spec and Locus MCP documentation
 * https://docs.paywithlocus.com/mcp-spec
 */

const LOCUS_MCP_SERVER_URL = process.env.LOCUS_MCP_SERVER_URL || "https://mcp.paywithlocus.com";
const LOCUS_API_KEY = process.env.LOCUS_API_KEY;

// Hardcoded recipient wallet
const RECIPIENT_WALLET = "0xecc65b77966d59a7b22c42ebdf8a81a09d6cb19c";

interface MCPToolCallRequest {
  jsonrpc: "2.0";
  method: "tools/call";
  params: {
    name: string;
    arguments: Record<string, any>;
  };
  id: number | string;
}

interface MCPToolCallResponse {
  jsonrpc: "2.0";
  result?: {
    content: Array<{
      type: string;
      text?: string;
      [key: string]: any;
    }>;
  };
  error?: {
    code: number;
    message: string;
    data?: any;
  };
  id: number | string;
}

interface PaymentResult {
  success: boolean;
  txHash?: string;
  transactionId?: string;
  amount?: string;
  recipient?: string;
  error?: string;
}

export class LocusMCPClient {
  private sessionId: string;
  private requestId: number = 0;

  constructor() {
    this.sessionId = `session-${Date.now()}-${Math.random().toString(36).substring(7)}`;
    
    if (!LOCUS_API_KEY) {
      console.warn("[LocusMCP] LOCUS_API_KEY not configured");
    }
  }

  /**
   * Call the send_to_address tool on Locus MCP server
   * This sends USDC from your Locus-managed wallet to the recipient
   */
  async sendToAddress(amount: number, memo: string): Promise<PaymentResult> {
    if (!LOCUS_API_KEY) {
      return {
        success: false,
        error: "LOCUS_API_KEY not configured",
      };
    }

    try {
      console.log(`[LocusMCP] Calling send_to_address tool`);
      console.log(`[LocusMCP] Amount: ${amount} USDC`);
      console.log(`[LocusMCP] Recipient: ${RECIPIENT_WALLET}`);
      console.log(`[LocusMCP] Memo: ${memo}`);

      const requestPayload: MCPToolCallRequest = {
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name: "send_to_address",
          arguments: {
            address: RECIPIENT_WALLET,
            amount: amount,
            memo: memo,
          },
        },
        id: ++this.requestId,
      };

      const response = await fetch(`${LOCUS_MCP_SERVER_URL}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json, text/event-stream",
          "Authorization": `Bearer ${LOCUS_API_KEY}`,
          "X-Session-ID": this.sessionId,
        },
        body: JSON.stringify(requestPayload),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`MCP server error: ${response.status} - ${errorText}`);
      }

      // Handle both JSON and Server-Sent Events (SSE) responses
      const contentType = response.headers.get("content-type") || "";
      let mcpResponse: MCPToolCallResponse;

      if (contentType.includes("text/event-stream")) {
        // Parse SSE response
        const text = await response.text();
        const lines = text.split("\n");
        let jsonData = "";
        
        for (const line of lines) {
          if (line.startsWith("data: ")) {
            jsonData = line.substring(6);
            break;
          }
        }
        
        if (!jsonData) {
          throw new Error("No data found in SSE response");
        }
        
        mcpResponse = JSON.parse(jsonData);
      } else {
        // Parse regular JSON response
        mcpResponse = await response.json();
      }

      if (mcpResponse.error) {
        throw new Error(
          `MCP tool error: ${mcpResponse.error.message} (code: ${mcpResponse.error.code})`
        );
      }

      if (!mcpResponse.result) {
        throw new Error("No result returned from MCP server");
      }

      // Parse the result from MCP response
      const resultContent = mcpResponse.result.content[0];
      let resultData: any;
      
      if (resultContent.text) {
        const text = resultContent.text;
        console.log(`[LocusMCP] Raw response:`, text);
        
        // Try to parse as JSON first
        try {
          resultData = JSON.parse(text);
        } catch {
          // Check if it's an error message
          if (text.includes("❌") || text.toLowerCase().includes("failed") || text.toLowerCase().includes("error")) {
            throw new Error(text);
          }
          
          // If not JSON, treat as success message and extract transaction ID
          resultData = {
            message: text,
            success: true,
          };
          
          // Try to extract transaction ID from text (e.g., "Transaction ID: 0x...")
          const txMatch = text.match(/(?:transaction|tx)(?:\s+id)?[:\s]+([0-9a-fx]+)/i);
          if (txMatch) {
            resultData.transactionId = txMatch[1];
          }
        }
      } else {
        resultData = resultContent;
      }

      console.log(`[LocusMCP] Payment successful:`, resultData);

      return {
        success: true,
        txHash: resultData.transactionId || resultData.txHash || resultData.transaction_id || `locus-${Date.now()}`,
        transactionId: resultData.transactionId || resultData.transaction_id,
        amount: resultData.amount || amount.toString(),
        recipient: RECIPIENT_WALLET,
      };
    } catch (error: any) {
      console.error(`[LocusMCP] Payment failed:`, error.message);
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Get payment context (budget, balance, contacts)
   * Requires scope: payment_context:read
   */
  async getPaymentContext(): Promise<string | null> {
    if (!LOCUS_API_KEY) {
      return null;
    }

    try {
      const requestPayload: MCPToolCallRequest = {
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name: "get_payment_context",
          arguments: {},
        },
        id: ++this.requestId,
      };

      const response = await fetch(`${LOCUS_MCP_SERVER_URL}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json, text/event-stream",
          "Authorization": `Bearer ${LOCUS_API_KEY}`,
          "X-Session-ID": this.sessionId,
        },
        body: JSON.stringify(requestPayload),
      });

      if (!response.ok) {
        throw new Error(`Failed to get payment context: ${response.status}`);
      }

      const mcpResponse: MCPToolCallResponse = await response.json();

      if (mcpResponse.error || !mcpResponse.result) {
        return null;
      }

      const resultContent = mcpResponse.result.content[0];
      return resultContent.text || JSON.stringify(resultContent);
    } catch (error: any) {
      console.error(`[LocusMCP] Failed to get payment context:`, error.message);
      return null;
    }
  }
}

export const locusMCPClient = new LocusMCPClient();

