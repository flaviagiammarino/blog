:layout: post

.. post:: December 12, 2026
    :tags: Amazon Bedrock AgentCore
    :category: Agentic AI
    :author: Flavia
    :description: Build an agent that triages time series anomalies with Amazon Bedrock AgentCore
    :keywords: Time Series, Anomaly Detection, Amazon Bedrock AgentCore, Amazon Timestream, Amazon SageMaker
    :image_src: https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/agentcore-time-series-anomaly-triage-architecture.png
    :image_alt: Architecture diagram of a scheduled anomaly detection job that stores readings in Amazon Timestream for InfluxDB, reconstructs them with a real-time model endpoint on Amazon SageMaker and reads anomaly thresholds from Amazon DynamoDB, and of a Strands agent on Amazon Bedrock AgentCore Runtime that queries the readings, retrieves reports from an Amazon Bedrock knowledge base backed by Amazon S3 and S3 Vectors, reads and saves its decisions in Amazon DynamoDB, and notifies the engineers through Amazon SNS.
    :summary: An agent on Amazon Bedrock AgentCore that triages the anomalies flagged by a time series anomaly detection model, and notifies the engineers only about the anomalies that are not already known.

###############################################################################################################################
Triaging time series anomalies with an agent on Amazon Bedrock AgentCore
###############################################################################################################################

.. raw:: html

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/agentcore-time-series-anomaly-triage-architecture.png"
        class="figure-image"
        alt="Architecture diagram of a scheduled anomaly detection job that stores readings in Amazon Timestream for InfluxDB, reconstructs them with a real-time model endpoint on Amazon SageMaker and reads anomaly thresholds from Amazon DynamoDB, and of a Strands agent on Amazon Bedrock AgentCore Runtime that queries the readings, retrieves reports from an Amazon Bedrock knowledge base backed by Amazon S3 and S3 Vectors, reads and saves its decisions in Amazon DynamoDB, and notifies the engineers through Amazon SNS."
    >

1. Overview
***************************************************************************************************************

Time series anomaly detection models identify the observations that do not follow the normal pattern of the data,
but they do not explain what caused them.
In large-scale deployments, the number of alerts can exceed what the engineers can realistically review.
Some of these alerts are unnecessary, as the engineers already know about the anomaly,
for instance because it was caused by planned maintenance on a device, or by a fault for which an incident has already been opened.
An agent can review the anomalies before the engineers are alerted, and notify them only about the anomalies that need to be investigated.

This post shows how to build an agent on Amazon Bedrock AgentCore for triaging the anomalies flagged by a time series anomaly detection model.
The anomalies are detected by the MOMENT time series foundation model,
which is deployed on Amazon SageMaker as outlined in `this post <https://flaviagiammarino.com/blog/sagemaker-moment-anomaly-detection.html>`__.
The agent uses Amazon Ergo as its language model, and is given tools for querying the readings of the devices in Amazon Timestream for InfluxDB,
for searching the reports filed by the engineers in an Amazon Bedrock knowledge base, and for notifying the engineers through Amazon SNS about the anomalies that require their attention.

The rest of this post is organized as follows.
`Section 2 <#solution>`_ describes the solution, which consists of the anomaly detection job and the anomaly triage agent.
`Section 3 <#code>`_ walks through the code of the agent, including its tools, system prompt, structured output and entrypoint.
`Section 4 <#demonstration>`_ replays the solution on synthetic time series and engineer reports, and presents the decisions and the traces of the agent.
`Section 5 <#conclusion>`_ summarizes the approach and discusses its practical limitations.

2. Solution
***************************************************************************************************************

The solution has two parts: an anomaly detection job and an agent.
The anomaly detection job runs on a schedule, detects the anomalies and, if there are any, invokes the agent to review them.

2.1 Anomaly detection job
===============================================================================================================

The anomaly detection job reads the most recent readings of each device from Amazon Timestream for InfluxDB and reconstructs them with the MOMENT model,
which is deployed on an Amazon SageMaker real-time endpoint as described in `this post <https://flaviagiammarino.com/blog/sagemaker-moment-anomaly-detection.html>`__.
The model takes the readings as input and returns their reconstructions, which represent their expected normal values.
The model is pre-trained on a large collection of time series datasets and can be used zero-shot, that is, without fine-tuning it on the readings of the devices.

A reading is flagged when its absolute reconstruction error exceeds a threshold.
The reconstruction error is the difference between the reading and its reconstruction.
It is small for a normal reading, but it is never exactly zero, as the model does not reproduce the noise in the data.
Each device has its own threshold, which is calibrated in advance as a multiple of the median absolute deviation of the reconstruction errors on a period without anomalies, and is stored in Amazon DynamoDB.

As an anomalous event can affect several consecutive readings, the anomaly detection job merges the consecutive flagged readings of each device into segments, each of which is one anomaly, so that the agent triages the event once, and not once for each reading.

The workflow of the anomaly detection job is shown in `Figure 1 <#figure-1>`_.

.. raw:: html

    <div id="figure-1" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-detection-job.png"
        class="figure-image narrow"
        alt="Workflow diagram of the anomaly detection job: the most recent readings of each device are read from the database and reconstructed with the model, the readings with an error above the threshold are flagged, consecutive flagged readings are merged into anomalies, and the agent is invoked on each new or ongoing anomaly."
    >

    <p>
    <span class="figure-label">Figure 1:</span>
    <span>Workflow of the anomaly detection job.</span>
    </p>

    </div>

2.2 Anomaly triage agent
===============================================================================================================

The agent receives each anomaly from the anomaly detection job and decides whether the engineers should be notified about it.
The agent does not perform root cause analysis, as it does not try to establish the cause of an anomaly.

The agent classifies the anomaly as explained, if a report describes work or an event that accounts for the anomaly,
as known, if the anomaly is a recurrence of a problem for which an incident is still open, and as unexplained in all other cases.
It notifies the engineers only if the anomaly is unexplained.

At the end of each invocation, the decision is saved to a DynamoDB table, together with the reason given by the agent, the reports that account for the anomaly,
and whether the engineers were notified.
The decisions are saved to a table, and not to AgentCore Memory, as they are records that the agent needs to retrieve exactly,
by device and by time, and that the engineers should be able to inspect.

The agent is built with Strands Agents and runs on AgentCore Runtime, with Amazon Ergo on Amazon Bedrock as the language model.
The language model is not given a fixed procedure to follow.
It is given four tools, and it decides which tools to call, with which inputs and in which order, until it has enough information to take a decision.

1. **Database query tool.** This tool returns the readings of a device over a specified time window,
   together with their reconstructions and anomaly flags, all of which are retrieved from the InfluxDB database.
   With this tool, the agent can inspect the readings before and after an anomaly, and compare a new anomaly with previous ones,
   for instance to determine whether it is a recurrence of a known issue.

2. **Knowledge base search tool.** This tool searches the reports filed by the engineers, to find out whether an anomaly is already accounted for,
   for instance by planned maintenance or by an open incident.
   This post assumes that the reports are short notes written by the engineers.
   Each report is therefore ingested into the knowledge base with no chunking, and the tool returns the full text of the reports that it finds.
   The reports are stored in Amazon S3 together with their metadata, and are ingested into an Amazon Bedrock knowledge base backed by Amazon S3 Vectors,
   with the embeddings generated by Amazon Titan Text Embeddings V2.
   The search query is written by the language model, which can also filter the results by the metadata of the reports,
   such as the device that a report refers to, its type, its status and the time at which it was filed.

3. **Decision lookup tool.** This tool returns the previous decisions of the agent, which are read from the DynamoDB table.
   As an ongoing anomaly is sent to the agent multiple times, the agent needs to verify whether an anomaly was already triaged,
   and whether the engineers were notified about it.

4. **Notification tool.** This tool sends a message written by the language model to the engineers, through Amazon SNS. The tool keeps a record of the messages that it sends. The decision saved to the DynamoDB table uses this record to state whether the engineers were notified, and does not rely on the language model to report it.

The workflow of the agent is shown in `Figure 2 <#figure-2>`_.

.. raw:: html

    <div id="figure-2" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-triage-agent.png"
        class="figure-image"
        alt="Workflow diagram of the anomaly triage agent: the agent investigates a new or ongoing anomaly using three tools, which query the readings in the database, search the reports in the knowledge base and read the previous decisions in the table; it classifies the anomaly as explained, known or unexplained, notifies the engineers if the anomaly is unexplained and they have not yet been notified, and saves the decision in the table."
    >

    <p>
    <span class="figure-label">Figure 2:</span>
    <span>Workflow of the anomaly triage agent.</span>
    </p>

    </div>

3. Code
***************************************************************************************************************

The full code is provided in this post's `GitHub repository <https://github.com/flaviagiammarino/agentcore-time-series-anomaly-triage>`__,
which contains the Python code of the agent, with its ``Dockerfile`` and the script that builds its container image,
the AWS CloudFormation template of the supporting infrastructure,
and a notebook with the code that calibrates the anomaly thresholds, deploys the agent, runs the anomaly detection job and the agent
on a synthetic dataset of readings and reports, and cleans up all the resources after completion.
This section only walks through the code of the agent (``agent/agent.py``).

The agent starts by reading its configuration from the environment variables and by creating the clients.

.. code:: python

    import os
    import json
    import boto3
    import pandas as pd
    from typing import Literal
    from pydantic import BaseModel, Field
    from influxdb_client_3 import InfluxDBClient3
    from boto3.dynamodb.conditions import Attr, Key
    from bedrock_agentcore.runtime import BedrockAgentCoreApp, RequestContext
    from strands import Agent, tool

    # Bedrock model ID
    MODEL_ID = os.environ["MODEL_ID"]

    # Bedrock knowledge base ID
    KNOWLEDGE_BASE_ID = os.environ["KNOWLEDGE_BASE_ID"]

    # SNS topic ARN
    SNS_TOPIC_ARN = os.environ["SNS_TOPIC_ARN"]

    # DynamoDB table with the decisions of the agent
    DYNAMODB_TABLE = os.environ["DYNAMODB_TABLE"]

    # InfluxDB endpoint, port and database
    INFLUXDB_ENDPOINT = os.environ["INFLUXDB_ENDPOINT"]
    INFLUXDB_PORT = os.environ["INFLUXDB_PORT"]
    INFLUXDB_DATABASE = os.environ["INFLUXDB_DATABASE"]

    # InfluxDB table with the readings, the reconstructions and the anomaly flags
    INFLUXDB_TABLE = os.environ["INFLUXDB_TABLE"]

    # ARN of the Secrets Manager secret with the InfluxDB token
    INFLUXDB_SECRET_ARN = os.environ["INFLUXDB_SECRET_ARN"]

    # Bedrock knowledge base runtime client
    bedrock_agent_runtime = boto3.client("bedrock-agent-runtime")

    # SNS client
    sns = boto3.client("sns")

    # DynamoDB table with the decisions of the agent
    decisions_table = boto3.resource("dynamodb").Table(DYNAMODB_TABLE)

    # InfluxDB client, using the token stored in Secrets Manager. The token is read once, when the agent
    # starts, so if the token is rotated a running session keeps using the old one until it ends. In
    # production, the client would be created again when the database rejects the token, and the old
    # token would be kept valid for a grace period after the rotation.
    influxdb = InfluxDBClient3(
        host=f"https://{INFLUXDB_ENDPOINT}:{INFLUXDB_PORT}",
        token=json.loads(
            boto3.client("secretsmanager").get_secret_value(SecretId=INFLUXDB_SECRET_ARN).get("SecretString")
        )["token"],
        database=INFLUXDB_DATABASE,
    )

3.1 Tools
===============================================================================================================

The agent is given four tools. The first tool, ``get_device_readings``, is the tool with which the agent inspects the readings around an anomaly.
The language model provides the device, the start and the end of the time window, and the length of the intervals over which the readings are aggregated.
For each interval, the tool returns the minimum, the mean and the maximum of the readings, the mean of their reconstructions and the number of flagged readings.
With an interval of one minute, it returns the individual readings.
The aggregation is done by InfluxDB, and at most 200 intervals are returned, so that a long time window does not fill the context of the language model.

.. code:: python

    @tool
    def get_device_readings(device_id: str, start_time: str, end_time: str, interval_minutes: int) -> list[dict]:
        """
        Get the readings of a device over a period of time, aggregated over intervals of a given length.

        The readings of the device between `start_time` and `end_time` are read from the time series
        database, together with the expected readings reconstructed by the anomaly detection model
        and the flags indicating when the absolute difference between the two is above the calibrated
        threshold of the device.

        The readings are grouped into consecutive intervals of `interval_minutes` minutes, starting
        from `start_time`. There is one reading per minute, so an interval of one minute returns the
        individual readings.

        Returns the intervals in chronological order, each with its start time (UTC), the number of
        readings, the minimum, mean and maximum of the observed readings, the mean of the expected
        readings and the number of flagged readings. The intervals with no readings are left out.
        At most 200 intervals are returned, starting from `start_time`.

        Args:
            device_id: ID of the device, for instance "A".
            start_time: Start of the period, in UTC, formatted as "YYYY-MM-DD HH:MM:SS".
            end_time: End of the period, in UTC, formatted as "YYYY-MM-DD HH:MM:SS".
            interval_minutes: Length of the intervals, in minutes.
        """
        # Get the start and the end of the period
        start = pd.Timestamp(start_time).tz_localize(None)
        end = pd.Timestamp(end_time).tz_localize(None)

        # Check that the period is not empty
        if end < start:
            raise ValueError("The end time cannot be before the start time.")

        # Check that the intervals are not shorter than the time between two readings
        if interval_minutes < 1:
            raise ValueError("The interval must be of at least one minute.")

        # Aggregate the readings of the device over the intervals. The values provided by the model
        # are passed as query parameters, such that they cannot change the query.
        intervals = influxdb.query_dataframe(
            # Start of the interval that each reading falls into, counted from the start of the period
            f"SELECT DATE_BIN(CAST($interval AS INTERVAL), time, CAST($start_time AS TIMESTAMP)) AS start_time, "
            # Number of readings in the interval
            f"COUNT(value) AS num_readings, "
            # Minimum, mean and maximum of the observed readings
            f"MIN(value) AS observed_min, "
            f"AVG(value) AS observed_mean, "
            f"MAX(value) AS observed_max, "
            # Mean of the readings expected by the anomaly detection model
            f"AVG(reconstruction) AS expected_mean, "
            # Number of readings flagged as anomalous
            f"SUM(CASE WHEN flag THEN 1 ELSE 0 END) AS num_flagged "
            # Table with the readings, the reconstructions and the flags
            f"FROM {INFLUXDB_TABLE} "
            # Keep the readings of the device over the period, where the end is included
            f"WHERE id = $device_id "
            f"AND time >= $start_time "
            f"AND time <= $end_time "
            # Return one row per interval, in chronological order
            f"GROUP BY start_time "
            f"ORDER BY start_time "
            # Cap the number of intervals, such that the output of the tool does not fill the context
            # window of the model with too many readings
            f"LIMIT 200",
            query_parameters={
                "device_id": device_id,
                "start_time": f"{start.isoformat()}Z",
                "end_time": f"{end.isoformat()}Z",
                "interval": f"{interval_minutes} minutes",
            },
        )

        # Return the intervals, with the times as strings and the values rounded to two decimals
        return [
            {
                "start_time": str(pd.Timestamp(row["start_time"]).tz_localize(None)),
                "num_readings": int(row["num_readings"]),
                "observed_min": round(float(row["observed_min"]), 2),
                "observed_mean": round(float(row["observed_mean"]), 2),
                "observed_max": round(float(row["observed_max"]), 2),
                "expected_mean": round(float(row["expected_mean"]), 2),
                "num_flagged": int(row["num_flagged"]),
            }
            for _, row in intervals.iterrows()
        ]

The second tool, ``retrieve_reports``, is the tool with which the agent finds out whether an anomaly is already known to the engineers,
for instance because it was caused by planned maintenance, or because an incident is already open for it.
It searches the reports in the Bedrock knowledge base using a query and metadata filters specified by the language model.
The tool returns the five reports that are most similar to the query, each with its metadata, its full text and its similarity score.

.. code:: python

    @tool
    def retrieve_reports(
            query: str,
            device_ids: list[str] | None = None,
            report_types: list[str] | None = None,
            status: str | None = None,
            filed_after: str | None = None,
    ) -> list[dict]:
        """
        Search the maintenance, incident and inspection reports of the devices, together with the
        site-level notices.

        Returns the five reports that are most similar to the query, each with its ID, type, device,
        status, text and similarity score. The filters are optional and are applied together: a report
        is returned only if it matches all the filters that are provided. Without filters, all the
        reports are searched.

        Args:
            query: Text that the reports are compared with, for instance "fault on device B".
            device_ids: Devices of the reports, for instance ["C", "D"]. The site-level notices, which
                can affect several devices, have device "site" and are returned only if "site" is in
                the list, for instance ["C", "site"].
            report_types: Types of the reports, among "incident", "inspection", "maintenance" and "notice".
            status: Status of the reports, "open" or "closed" for the incident reports and "planned"
                for the other reports.
            filed_after: Time after which the reports were filed, in UTC, formatted as
                "YYYY-MM-DD HH:MM:SS". This is the time at which a report was filed, which can be
                later than the time of the work or of the event that the report describes.
        """
        # Define the search configuration: return the five closest reports, keeping only those that match
        # all the filters provided by the model
        search_configuration = {"numberOfResults": 5}
        filters = [
            ("device_id", "in", device_ids),
            ("report_type", "in", report_types),
            ("status", "equals", status),
            ("created_time", "greaterThan", filed_after and int(pd.to_datetime(filed_after, utc=True).timestamp())),
        ]
        conditions = [{operator: {"key": key, "value": value}} for key, operator, value in filters if value]
        if conditions:
            search_configuration["filter"] = conditions[0] if len(conditions) == 1 else {"andAll": conditions}

        # Search the knowledge base: the query is embedded and compared with the embeddings of the reports,
        # and the reports that match the filters are returned in decreasing order of similarity
        response = bedrock_agent_runtime.retrieve(
            knowledgeBaseId=KNOWLEDGE_BASE_ID,
            retrievalQuery={"text": query},
            retrievalConfiguration={"vectorSearchConfiguration": search_configuration},
        )

        # Return the metadata, the text and the similarity score of each report. The reports are not split
        # into chunks, so each result is a full report, and the score measures how close it is to the query
        return [
            {
                "report_id": result["metadata"].get("report_id"),
                "report_type": result["metadata"].get("report_type"),
                "device_id": result["metadata"].get("device_id"),
                "status": result["metadata"].get("status"),
                "text": result["content"]["text"],
                "score": result["score"],
            }
            for result in response["retrievalResults"]
        ]

The third tool, ``get_decisions``, is the tool with which the agent verifies whether an anomaly was already triaged, and whether the engineers were notified about it.
The language model provides the device and a time window, and the tool returns the decisions taken on the anomalies of that device that were detected in the window, which it reads from the DynamoDB table.

.. code:: python

    @tool
    def get_decisions(device_id: str, start_time: str, end_time: str) -> list[dict]:
        """
        Get the decisions taken on the anomalies of a device over a period of time.

        Each time that anomalies are triaged, the decisions are saved to the decisions table. The decisions
        on the anomalies of the device that were detected between `start_time` and `end_time` are read
        from the table. An anomaly that lasts across several detection times has one decision for each
        of them.

        Returns the decisions from the most recent to the oldest, each with the detection time (UTC),
        the start and end time of the anomaly (UTC), the decision, the IDs of the reports that account
        for the anomaly, the reason and whether a notification was sent to the engineers at that
        detection time. At most 50 decisions are returned.

        Args:
            device_id: ID of the device, for instance "A".
            start_time: Start of the period, in UTC, formatted as "YYYY-MM-DD HH:MM:SS".
            end_time: End of the period, in UTC, formatted as "YYYY-MM-DD HH:MM:SS". The decisions
                taken at this time are included.
        """
        # Get the start and the end of the period, in the format of the detection times saved in the table
        start = str(pd.Timestamp(start_time).tz_localize(None))
        end = str(pd.Timestamp(end_time).tz_localize(None))

        # Get the decisions on the device, from the most recent to the oldest, keeping the ones with
        # a detection time in the period
        response = decisions_table.query(
            KeyConditionExpression=Key("device_id").eq(device_id),
            FilterExpression=Attr("detection_time").between(start, end),
            ScanIndexForward=False,
        )

        # Return the 50 most recent decisions
        fields = ["detection_time", "start_time", "end_time", "decision", "report_ids", "reason", "notified"]
        return [{field: item[field] for field in fields} for item in response["Items"][:50]]

The fourth tool, ``send_notification``, is the tool with which the agent notifies the engineers about an unexplained anomaly.
The subject and the body of the message are written by the language model, and the message is published to the SNS topic that the engineers are subscribed to.
The tool also adds the ID of each message that it sends to a list, which the entrypoint uses to establish whether the engineers were notified during the invocation.

.. code:: python

    # IDs of the notifications sent during the current invocation. AgentCore Runtime runs each session
    # in its own environment, so only one invocation at a time uses this list.
    notifications = []


    @tool
    def send_notification(subject: str, message: str) -> dict:
        """
        Send a notification to the engineers.

        Returns the ID of the message that was sent.

        Args:
            subject: Subject line of the notification, of at most 100 characters.
            message: Body of the notification, in plain text.
        """
        # Publish the notification to the SNS topic, cutting the subject to the maximum length accepted by SNS
        response = sns.publish(
            TopicArn=SNS_TOPIC_ARN,
            Subject=subject[:100],
            Message=message,
        )

        # Record that a notification was sent, such that the decision does not rely on the model to report it
        notifications.append(response["MessageId"])

        # Return the ID of the message
        return {"message_id": response["MessageId"]}

3.2 System prompt
===============================================================================================================

The system prompt describes the task of the agent, the input that it receives from the anomaly detection job, and the three possible decisions.
It does not say how to investigate an anomaly, which is left to the language model.

.. code:: python

    # System prompt of the agent
    SYSTEM_PROMPT = (
        # Role of the agent
        "You triage anomalies detected in the readings of a set of devices. "
        "For each anomaly you decide whether the engineers already know about it or whether it needs their attention.\n\n"

        # Input of the agent
        "You receive the detection time and one anomaly. The anomaly has a device ID, a start and end time (UTC), "
        "the mean of the observed readings over the interval, the mean of the readings expected by the anomaly "
        "detection model over the interval, the largest absolute difference between the two and the threshold of the "
        "device. An anomaly that is still in progress is received again at the following detection times, with the "
        "readings added since.\n\n"

        # Possible decisions
        "Use the tools to investigate the anomaly, then classify it as:\n"
        "- \"explained\": a report describes work or an event that accounts for the anomaly.\n"
        "- \"known\": the anomaly is a recurrence of a problem for which an incident is still open.\n"
        "- \"unexplained\": everything else.\n\n"

        # When to notify the engineers
        "Send a notification to the engineers if the anomaly is unexplained and they have not already been notified "
        "about it, and only in that case. "
        "When in doubt, classify the anomaly as unexplained.\n\n"

        # Output of the agent
        "End with your decision on the anomaly."
    )

3.3 Structured output
===============================================================================================================

The agent returns its decision as structured output.
The language model is required to end each invocation by filling in a ``Decision`` object, which contains the decision (explained, known or unexplained), the reports that account for the anomaly, and the reason for the decision.

.. code:: python

    class Decision(BaseModel):
        """
        Outcome of the triage of the anomaly.

        Used as the structured output model of the agent: the model is required to end the investigation
        by filling in this object, which is validated and saved to the decisions table. It contains only
        what the model decides: the anomaly that the decision refers to is taken from the input, and
        whether the engineers were notified is taken from the calls to the notification tool.
        """
        # Decision, which can only take one of the three values
        decision: Literal["explained", "known", "unexplained"] = Field(description="Decision on the anomaly.")

        # Reports and reason behind the decision
        report_ids: list[str] = Field(
            description="IDs of the reports that account for the anomaly. Empty if the anomaly is unexplained."
        )
        reason: str = Field(description="Reason for the decision, in one or two sentences.")

3.4 Entrypoint
===============================================================================================================

The entrypoint creates a new agent with the language model, the four tools and the system prompt.
It builds the prompt from the detection time and the anomaly received from the anomaly detection job, and runs the agent.
The output of the language model is then combined with the device and the times of the anomaly, and with the record of the notifications sent during the invocation, and the resulting decision is saved to the DynamoDB table.

.. code:: python

    # Create the AgentCore app
    app = BedrockAgentCoreApp()


    # Define the entrypoint, which is the function that AgentCore runs when the agent is invoked
    @app.entrypoint
    def invoke(payload: dict, context: RequestContext):
        # Get the detection time and the anomaly to triage
        detection_time = str(pd.Timestamp(payload["detection_time"]).tz_localize(None))
        anomaly = payload["anomaly"]

        # Create a new agent for each invocation. The agent does not keep the previous conversations:
        # what it knows about the past comes from the tools.
        agent = Agent(
            model=MODEL_ID,
            tools=[get_device_readings, retrieve_reports, get_decisions, send_notification],
            system_prompt=SYSTEM_PROMPT,
        )

        # Build the prompt from the detection time and the anomaly
        prompt = (
            f"Detection time: {detection_time} UTC\n\n"
            f"Anomaly:\n{json.dumps(anomaly, indent=2)}"
        )

        # Run the agent, which returns its decision in the format defined above
        notifications.clear()
        output = agent(prompt, structured_output_model=Decision).structured_output

        # Build the decision. The device and the times are the ones received from the anomaly detection
        # job, and the notification is the one recorded by the tool, so neither is reported by the model.
        decision = {
            "device_id": anomaly["device_id"],
            "start_time": anomaly["start_time"],
            "end_time": anomaly["end_time"],
            "decision": output.decision,
            "report_ids": output.report_ids if output.decision != "unexplained" else [],
            "reason": output.reason,
            "notified": len(notifications) > 0,
        }

        # Save the decision to DynamoDB, together with the detection time and with the session ID, which
        # identifies the invocation in the traces. The sort key is the detection time followed by the
        # start time of the anomaly, such that the decisions taken on the same anomaly at different
        # detection times are all kept.
        decisions_table.put_item(
            Item={
                **decision,
                "decision_id": f"{detection_time}#{anomaly['start_time']}",
                "detection_time": detection_time,
                "session_id": context.session_id,
            }
        )

        # Return the decision
        return {"decision": decision}


    # Run the AgentCore app, which listens for invocations on port 8080
    if __name__ == "__main__":
        app.run()

4. Demonstration
***************************************************************************************************************

This section presents the results obtained by running the solution on the synthetic dataset of device readings and reports provided in the `GitHub repository <https://github.com/flaviagiammarino/agentcore-time-series-anomaly-triage>`__.
The dataset is used for illustration only, to show how the agent investigates the anomalies and reaches its decisions.
The results are not an evaluation of the agent's accuracy, which would require a larger set of anomalies and reports with known outcomes.

4.1 Data
===============================================================================================================

The dataset contains the readings of four devices, A, B, C and D, with one reading per minute.
Each device has 4,096 readings, from 2026-12-01 00:00 UTC to 2026-12-03 20:15 UTC.
The dataset is split at a deployment time ``T``, which is set to 2026-12-01 17:04 UTC.
The 1,024 readings of each device before ``T`` contain no anomalies, and are used for calibrating the thresholds.
The readings from ``T`` onwards contain six anomalies, and are used for running the anomaly detection job, which invokes the agent.

.. raw:: html

    <div id="figure-3" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/time-series.png"
        class="figure-image"
        alt="Time series plots of the readings of devices A, B, C and D from December 1 to December 3, with a dashed vertical line at the deployment time, December 1 at 17:04 UTC, and arrows at the six anomalies: zero readings on device A on December 2 at 05:56 UTC, spikes on device B on December 1 at 19:40 UTC and on December 2 at 22:52 UTC, a spike on device C on December 3 at 06:54 UTC, and zero readings on devices C and D on December 3 at 15:32 UTC."
    >

    <p>
    <span class="figure-label">Figure 3:</span>
    <span>Readings of the four devices. The dashed vertical line marks the deployment time, and the arrows mark the first anomalous reading of each anomaly.</span>
    </p>

    </div>

The dataset also contains four reports filed by the engineers over the same period.
The reports are short text files describing the work planned on the devices and the faults that are being investigated:
a maintenance report on device A (MNT-0001), an incident report on device B (INC-0001), an inspection report on device C (INS-0001)
and a site notice about devices C and D (NOT-0001).

.. code:: text

    Report ID: MNT-0001
    Type: maintenance
    Scope: Device A
    Status: planned
    Filed: 2026-12-01 10:00 UTC

    Planned maintenance on device A between 2026-12-02 05:52 UTC
    and 2026-12-02 06:05 UTC.

    The work requires the device to be switched off.

    Device A will be switched off at 2026-12-02 05:56 UTC and
    switched back on at 2026-12-02 05:59 UTC.

.. code:: text

    Report ID: INC-0001
    Type: incident
    Scope: Device B
    Status: open
    Filed: 2026-12-01 20:35 UTC

    Incident opened on 2026-12-01 20:35 UTC for a fault on
    device B, which was first observed at 2026-12-01 19:40 UTC.

    No work was in progress on the device at the time.

    The cause of the fault has not been identified and the
    fault has not been repaired.

    Device B stays in operation in the meantime.

.. code:: text

    Report ID: INS-0001
    Type: inspection
    Scope: Device C
    Status: planned
    Filed: 2026-12-02 18:00 UTC

    Planned inspection of device C between 2026-12-03 06:29 UTC
    and 2026-12-03 07:16 UTC.

    The inspection is visual only.

    Device C stays in operation throughout the inspection
    and no settings are changed.

.. code:: text

    Report ID: NOT-0001
    Type: notice
    Scope: Site
    Status: planned
    Filed: 2026-12-02 16:00 UTC

    Devices C and D will be switched off at 2026-12-03 15:32 UTC
    and switched back on at 2026-12-03 15:35 UTC because of work
    on the site.

    The other devices are not affected.

4.2 Agent decisions
===============================================================================================================

The data from ``T`` onwards are replayed as if they were arriving in real time, with one run of the anomaly detection job every five minutes.
Before each run, the readings received since the previous run are written to the database, and the reports filed since the previous run are added to the knowledge base,
so that the agent sees only the data that were available at that time.
This is done only for the demonstration: in practice, the readings and the reports arrive independently of the anomaly detection job.

The replay consists of 615 runs of the job. Six of them have anomalies to triage, and the agent is invoked seven times,
as the last of these runs has two anomalies, which are triaged in separate invocations. The decisions are shown in the table below.

.. list-table::
    :header-rows: 1
    :widths: 10 16 8 22 14 10 20

    * - Invocation
      - Detection time (UTC)
      - Device
      - Anomalous readings (UTC)
      - Decision
      - Notified
      - Reports
    * - 1
      - Dec 1, 19:45
      - B
      - Dec 1, 19:40 to 19:41
      - unexplained
      - yes
      -
    * - 2
      - Dec 2, 06:00
      - A
      - Dec 2, 05:56 to 05:58
      - explained
      - no
      - MNT-0001
    * - 3
      - Dec 2, 22:55
      - B
      - Dec 2, 22:52 to 22:53
      - known
      - no
      - INC-0001
    * - 4
      - Dec 3, 06:55
      - C
      - Dec 3, 06:54
      - unexplained
      - yes
      -
    * - 5
      - Dec 3, 07:00
      - C
      - Dec 3, 06:54 to 06:55
      - unexplained
      - no
      -
    * - 6
      - Dec 3, 15:35
      - C
      - Dec 3, 15:32 to 15:34
      - explained
      - no
      - NOT-0001
    * - 7
      - Dec 3, 15:35
      - D
      - Dec 3, 15:32 to 15:34
      - explained
      - no
      - NOT-0001

**Invocation 1 (Dec 1, 19:45 UTC): first spike on device B**

No report mentions device B when the spike is detected, so the agent classifies it as unexplained and notifies the engineers.
The email that the engineers receive is shown below the decision.

.. raw:: html

    <div id="figure-4" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-B-20261201-1945.png"
        class="figure-image"
        alt="Observed and expected readings of device B around the anomaly detected on December 1 at 19:45 UTC, which the agent classified as unexplained."
    >

    <p>
    <span class="figure-label">Figure 4:</span>
    <span>Observed and expected readings of device B around the anomaly detected on December 1 at 19:45 UTC, which the agent classified as unexplained.</span>
    </p>

    </div>

    <div class="agent-decision unexplained">

    <p><strong>Decision:</strong> unexplained<br><strong>Engineers notified:</strong> yes</p>

    <p><strong>Reason given by the agent:</strong> Device B showed a two-minute spike to ~117 (19:40-19:41 UTC) against an expected ~62, then returned to normal at 19:42. No maintenance, inspection, incident, or site notice report accounts for it, no open incident exists for device B, and no prior decision or notification exists for this anomaly. Engineers have been notified.</p>

    </div>

    <div class="agent-email">

    <div class="agent-email-header">

    <p><span class="agent-email-field">From</span> AWS Notifications &lt;no-reply@sns.amazonaws.com&gt;</p>

    <p><span class="agent-email-field">To</span> Engineers</p>

    <p><span class="agent-email-field">Subject</span> <strong>Unexplained anomaly on device B: 2-min spike to ~117 (expected ~62) on 2026-12-01</strong></p>

    </div>

    <div class="agent-email-body">

    <p>An anomaly was detected on device B at 2026-12-01 19:45 UTC.</p>

    <p>Anomaly interval: 2026-12-01 19:40:00 to 19:41:00 UTC (2 readings)<br>Observed mean: 116.55 (expected mean 61.97); readings 117.04 at 19:40 and 116.07 at 19:41.<br>Max absolute error: 54.83 (device threshold 20.71).</p>

    <p>Context: readings were normal (~61-63) through 19:39 and returned to normal (61.47) at 19:42, so this was a brief two-minute spike.</p>

    <p>Triage: no maintenance, inspection, incident, or site notice reports account for the event; there are no open incidents for device B and no prior notifications for this anomaly. Classification: unexplained. Please investigate.</p>

    </div>

    </div>

**Invocation 2 (Dec 2, 06:00 UTC): zero readings on device A**

The zero readings fall within the period in which the maintenance report says that the device is switched off,
so the agent classifies the anomaly as explained and does not notify the engineers.

.. raw:: html

    <div id="figure-5" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-A-20261202-0600.png"
        class="figure-image"
        alt="Observed and expected readings of device A around the anomaly detected on December 2 at 06:00 UTC, which the agent classified as explained."
    >

    <p>
    <span class="figure-label">Figure 5:</span>
    <span>Observed and expected readings of device A around the anomaly detected on December 2 at 06:00 UTC, which the agent classified as explained.</span>
    </p>

    </div>

    <div class="agent-decision explained">

    <p><strong>Decision:</strong> explained<br><strong>Engineers notified:</strong> no</p>

    <p><strong>Reason given by the agent:</strong> Planned maintenance report MNT-0001 states device A would be switched off at 05:56 UTC and back on at 05:59 UTC on 2026-12-02. Readings confirm the device dropped to 0.0 exactly at 05:56, remained at zero through 05:58, and resumed normal output at 05:59, matching the reported work.</p>

    </div>

**Invocation 3 (Dec 2, 22:55 UTC): second spike on device B**

The spike is detected after the incident report has been filed.
The agent finds the open incident and its own decision on the first spike, and classifies the new spike as a recurrence of the same fault, so no notification is sent.

.. raw:: html

    <div id="figure-6" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-B-20261202-2255.png"
        class="figure-image"
        alt="Observed and expected readings of device B around the anomaly detected on December 2 at 22:55 UTC, which the agent classified as known."
    >

    <p>
    <span class="figure-label">Figure 6:</span>
    <span>Observed and expected readings of device B around the anomaly detected on December 2 at 22:55 UTC, which the agent classified as known.</span>
    </p>

    </div>

    <div class="agent-decision known">

    <p><strong>Decision:</strong> known<br><strong>Engineers notified:</strong> no</p>

    <p><strong>Reason given by the agent:</strong> Device B again shows a brief two-minute spike to ~120 against an expected ~59, matching the 2026-12-01 19:40 anomaly on which open incident INC-0001 was raised (fault unresolved, device still in operation). This is a recurrence of the problem covered by the still-open incident, so no new notification is sent.</p>

    </div>

**Invocation 4 (Dec 3, 06:55 UTC): spike on device C**

The spike is first detected when only one of its readings has been received.
The inspection report covers this period, but the inspection is visual only, so the agent does not accept it as an explanation and notifies the engineers.
The email that the engineers receive is shown below the decision.

.. raw:: html

    <div id="figure-7" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-C-20261203-0655.png"
        class="figure-image"
        alt="Observed and expected readings of device C around the anomaly detected on December 3 at 06:55 UTC, which the agent classified as unexplained."
    >

    <p>
    <span class="figure-label">Figure 7:</span>
    <span>Observed and expected readings of device C around the anomaly detected on December 3 at 06:55 UTC, which the agent classified as unexplained.</span>
    </p>

    </div>

    <div class="agent-decision unexplained">

    <p><strong>Decision:</strong> unexplained<br><strong>Engineers notified:</strong> yes</p>

    <p><strong>Reason given by the agent:</strong> A single reading on device C spiked to 48.92 (expected 23.95, error 24.97 &gt; threshold 9.03) at 2026-12-03 06:54 UTC after a normal night. The only related report is a planned visual-only inspection (INS-0001) during which the device stays in operation with no settings changed, so it does not account for the spike; the site notice concerns a later switch-off. No open incident or prior decision exists for device C, so engineers were notified.</p>

    </div>

    <div class="agent-email">

    <div class="agent-email-header">

    <p><span class="agent-email-field">From</span> AWS Notifications &lt;no-reply@sns.amazonaws.com&gt;</p>

    <p><span class="agent-email-field">To</span> Engineers</p>

    <p><span class="agent-email-field">Subject</span> <strong>Unexplained anomaly on device C at 2026-12-03 06:54 UTC</strong></p>

    </div>

    <div class="agent-email-body">

    <p>Device C showed a single-reading spike at 2026-12-03 06:54 UTC: observed 48.92 vs expected 23.95 (max absolute error 24.97, device threshold 9.03). Readings were normal all night until this spike. A visual-only inspection (INS-0001, 06:29-07:16 UTC) was in progress, but it involves no operational changes and does not account for the spike. No open incident or prior decisions exist for device C. Please investigate.</p>

    </div>

    </div>

**Invocation 5 (Dec 3, 07:00 UTC): spike on device C, second detection**

Five minutes later, the same anomaly is sent to the agent again, as one more of its readings has been flagged since the previous run.
The agent finds its previous decision and does not notify the engineers a second time.

.. raw:: html

    <div id="figure-8" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-C-20261203-0700.png"
        class="figure-image"
        alt="Observed and expected readings of device C around the anomaly detected on December 3 at 07:00 UTC, which the agent classified as unexplained."
    >

    <p>
    <span class="figure-label">Figure 8:</span>
    <span>Observed and expected readings of device C around the anomaly detected on December 3 at 07:00 UTC, which the agent classified as unexplained.</span>
    </p>

    </div>

    <div class="agent-decision unexplained">

    <p><strong>Decision:</strong> unexplained<br><strong>Engineers notified:</strong> no</p>

    <p><strong>Reason given by the agent:</strong> Device C spiked to ~48.8 (expected ~24, threshold 9.03) for two readings at 06:54–06:55 UTC, then returned to normal at 06:56. No report accounts for it: the planned inspection INS-0001 is visual-only with the device in normal operation and no settings changed, the site notice NOT-0001 concerns a later switch-off at 15:32 UTC, and the only open incident (INC-0001) is for device B. This is the same anomaly already triaged as unexplained at the 06:55 detection time, when the engineers were notified, so no new notification was sent.</p>

    </div>

**Invocation 6 (Dec 3, 15:35 UTC): zero readings on device C**

The zero readings of devices C and D are detected by the same run of the job, and are triaged in two separate invocations.
The zero readings of device C fall within the period in which the site notice says that the two devices are switched off,
so the agent classifies the anomaly as explained and does not notify the engineers.
The last reading available at the detection time is the one at 15:34 UTC, so the end of the switch-off given in the reason is taken from the site notice, and not from the readings.

.. raw:: html

    <div id="figure-9" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-C-20261203-1535.png"
        class="figure-image"
        alt="Observed and expected readings of device C around the anomaly detected on December 3 at 15:35 UTC, which the agent classified as explained."
    >

    <p>
    <span class="figure-label">Figure 9:</span>
    <span>Observed and expected readings of device C around the anomaly detected on December 3 at 15:35 UTC, which the agent classified as explained.</span>
    </p>

    </div>

    <div class="agent-decision explained">

    <p><strong>Decision:</strong> explained<br><strong>Engineers notified:</strong> no</p>

    <p><strong>Reason given by the agent:</strong> Device C read exactly 0.0 from 15:32 to 15:34 UTC (expected ~20), which matches site notice NOT-0001: devices C and D were switched off at 15:32 UTC and back on at 15:35 UTC for site work. The anomaly ends exactly when power was restored, so it is explained by the planned switch-off.</p>

    </div>

**Invocation 7 (Dec 3, 15:35 UTC): zero readings on device D**

The agent reaches the same decision on device D, on the basis of the same site notice.

.. raw:: html

    <div id="figure-10" class="figure-block">

    <img
        src="https://flavia-giammarino-blog.s3.eu-west-2.amazonaws.com/agentcore-time-series-anomaly-triage/anomaly-D-20261203-1535.png"
        class="figure-image"
        alt="Observed and expected readings of device D around the anomaly detected on December 3 at 15:35 UTC, which the agent classified as explained."
    >

    <p>
    <span class="figure-label">Figure 10:</span>
    <span>Observed and expected readings of device D around the anomaly detected on December 3 at 15:35 UTC, which the agent classified as explained.</span>
    </p>

    </div>

    <div class="agent-decision explained">

    <p><strong>Decision:</strong> explained<br><strong>Engineers notified:</strong> no</p>

    <p><strong>Reason given by the agent:</strong> Site notice NOT-0001 states that device D was switched off from 2026-12-03 15:32 UTC until 15:35 UTC for work on the site. The anomaly (15:32–15:34, observed readings of 0.0 against expected ~37) matches this planned shutdown exactly, so no notification is needed.</p>

    </div>

4.3 Agent traces
===============================================================================================================

The container of the agent runs with the OpenTelemetry instrumentation, so each invocation is recorded as a trace in Amazon CloudWatch.
The table below summarizes the seven invocations.
For each invocation, it shows the number of language model calls, the number of calls to each tool, the duration,
and the numbers of input and output tokens, which are the totals across the language model calls.

.. list-table::
    :header-rows: 1
    :widths: 10 8 13 10 9 11 10 10 8 9 9

    * - Invocation
      - Device
      - Agent decision
      - Language model calls
      - InfluxDB queries
      - Knowledge base searches
      - DynamoDB table lookups
      - SNS notifications
      - Seconds
      - Input tokens
      - Output tokens
    * - 1
      - B
      - unexplained
      - 5
      - 2
      - 6
      - 1
      - 1
      - 15.0
      - 25,322
      - 1,812
    * - 2
      - A
      - explained
      - 2
      - 1
      - 1
      - 1
      - 0
      - 7.3
      - 5,604
      - 701
    * - 3
      - B
      - known
      - 2
      - 1
      - 1
      - 1
      - 0
      - 6.1
      - 6,886
      - 590
    * - 4
      - C
      - unexplained
      - 4
      - 2
      - 2
      - 2
      - 1
      - 13.1
      - 34,176
      - 2,300
    * - 5
      - C
      - unexplained
      - 3
      - 1
      - 2
      - 1
      - 0
      - 8.1
      - 11,559
      - 1,034
    * - 6
      - C
      - explained
      - 3
      - 1
      - 1
      - 1
      - 0
      - 6.4
      - 8,844
      - 712
    * - 7
      - D
      - explained
      - 2
      - 1
      - 1
      - 1
      - 0
      - 4.9
      - 4,868
      - 551

The agent reads its previous decisions in every invocation, although the system prompt does not ask for it.
The explained and the known anomalies take two or three language model calls and less than ten seconds.
The unexplained ones take up to five language model calls and up to six knowledge base searches, as the agent repeats the search with different queries and filters
before concluding that no report accounts for the anomaly.

The trace of invocation 4, in which the spike on device C is classified as unexplained, is shown below.
It contains the text written by the language model, and the tool calls, with the inputs chosen by the language model and the outputs returned by the tools.
The outputs of the tools are truncated to 300 characters, and the final call with which the language model returns its decision is left out.

.. code:: text

    [text] I'll investigate this anomaly on device C. Let me gather readings, reports, and past decisions in parallel.

    [tool] get_device_readings({"device_id": "C", "start_time": "2026-12-03 06:30:00", "end_time": "2026-12-03 07:10:00", "interval_minutes": 1})
        -> [{"start_time": "2026-12-03 06:30:00", "num_readings": 1, "observed_min": 11.97, "observed_mean": 11.97, "observed_max": 11.97, "expected_mean": 13.45, "num_flagged": 0}, {"start_time": "2026-12-03 06:31:00", "num_readings": 1, "observed_min": 11.54, "observed_mean": 11.54, "observed_max": 11.54, "e...

    [tool] retrieve_reports({"query": "anomaly on device C", "device_ids": ["C", "site"]})
        -> [{"report_id": "INS-0001", "report_type": "inspection", "device_id": "C", "status": "planned", "text": "Report ID: INS-0001\nType: inspection\nScope: Device C\nStatus: planned\nFiled: 2026-12-02 18:00 UTC\n\nPlanned inspection of device C between 2026-12-03 06:29 UTC and 2026-12-03 07:16 UTC.\n\nThe...

    [tool] get_decisions({"device_id": "C", "start_time": "2026-11-25 00:00:00", "end_time": "2026-12-03 06:55:00"})
        -> []

    [text] The readings show a single-minute spike at 06:54 (48.92 vs expected 23.95) during a planned visual inspection window. Let me check for any incident history on device C and similar past spikes before deciding.

    [tool] retrieve_reports({"device_ids": ["C"], "query": "spike or sensor fault on device C", "report_types": ["incident"]})
        -> []

    [tool] get_decisions({"device_id": "C", "end_time": "2026-12-03 06:55:00", "start_time": "2026-10-01 00:00:00"})
        -> []

    [tool] get_device_readings({"device_id": "C", "end_time": "2026-12-03 06:54:00", "interval_minutes": 5, "start_time": "2026-12-03 00:00:00"})
        -> [{"start_time": "2026-12-03 00:00:00", "num_readings": 5, "observed_min": 12.81, "observed_mean": 14.6, "observed_max": 17.22, "expected_mean": 15.86, "num_flagged": 0}, {"start_time": "2026-12-03 00:05:00", "num_readings": 5, "observed_min": 10.02, "observed_mean": 11.23, "observed_max": 12.38, "ex...

    [text] The evidence is clear. Let me summarize my findings:

    - **Readings**: Device C was normal all night (00:00–06:53). At 06:54, a single reading spiked to 48.92 against an expected 23.95 (error 24.97, threshold 9.03). No prior flagged readings exist.
    - **Reports**: The only device-C report is INS-0001, a *visual-only* inspection planned for 06:29–07:16 on 2026-12-03 — the device stays in operation and no settings are changed. It does not account for a sudden doubling of the reading (readings were normal for the first 24 minutes of the inspection window). The site notice (NOT-0001) concerns a switch-off at 15:32, hours later, and is irrelevant.
    - **History**: No incident reports and no past triage decisions exist for device C, so this is not a known recurring problem and no notification has been sent yet.

    The inspection does not explain this spike, so the anomaly is unexplained and the engineers must be notified.

    [tool] send_notification({"subject": "Unexplained anomaly on device C at 2026-12-03 06:54 UTC", "message": "Device C showed a single-reading spike at 2026-12-03 06:54 UTC: observed 48.92 vs expected 23.95 (max absolute error 24.97, device threshold 9.03). Readings were normal all night until this spike. A visual-only inspection (INS-0001, 06:29-07:16 UTC) was in progress, but it involves no operational changes and does not account for the spike. No open incident or prior decisions exist for device C. Please investigate."})
        -> {"message_id": "e1420708-fc59-5544-b2c1-64929ae0d0df"}

The agent starts with three tool calls in parallel: it retrieves the readings around the spike, the reports on device C and on the site, and its previous decisions on the device.
The search returns the inspection report, and there are no previous decisions.
The agent then searches for incident reports on device C, looks for previous decisions over a longer period, and retrieves the readings of the device since midnight,
none of which shows an earlier problem.
As the inspection is visual only and does not account for the spike, the agent concludes that the anomaly is unexplained and notifies the engineers.

5. Conclusion
***************************************************************************************************************

This post showed how to build an agent on Amazon Bedrock AgentCore that triages the anomalies flagged by a time series anomaly detection model.
The anomaly detection job reconstructs the readings of the devices with the MOMENT model deployed on Amazon SageMaker in `this post <https://flaviagiammarino.com/blog/sagemaker-moment-anomaly-detection.html>`__,
flags the readings whose reconstruction error exceeds a threshold, and merges the consecutive flagged readings into anomalies.
The agent investigates each anomaly with tools that query the readings in Amazon Timestream for InfluxDB, search the reports filed by the engineers in an Amazon Bedrock knowledge base, and look up its previous decisions logged in an Amazon DynamoDB table.
The language model, Amazon Ergo, decides which tools to call, with which inputs and in which order.
When it has enough information to make a decision, the agent classifies the anomaly as explained, known or unexplained, and notifies the engineers about the unexplained anomalies through Amazon SNS.

The approach has four main practical limitations:

* An unexplained anomaly has no natural stopping point. The agent cannot confirm that no report exists, so the language model decides when it has searched enough, and it can make many tool calls before concluding that the anomaly is unexplained.

* A report can hide a real fault. If a fault occurs while a device is under maintenance, the agent finds a report that accounts for the anomaly and classifies it as explained.

* The reports are assumed to be short, so that each report is retrieved as a whole. Longer reports would need to be split into chunks, and the agent would then decide on the passages returned by the search, which may not include the part of a report that matters.

* Each anomaly is triaged on its own. When the same event affects several devices, the agent is invoked once for each device and repeats the same investigation each time.
  For an unexplained event, the engineers also receive one notification for each device, instead of a single notification for the event.