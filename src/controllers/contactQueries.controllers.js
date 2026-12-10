const { MongodbData } = require("../config/mongodb");

let SubmitContactQuery = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("contactQueries");

    let { name, email, subject, message } = req.body;

    if (!name || !email || !subject || !message) {
      return res.status(400).send({
        success: false,
        message: "All fields are required",
      });
    }

    let query = {
      name,
      email,
      subject,
      message,
      status: "new",
      createdAt: new Date(),
    };

    let result = await collection.insertOne(query);

    if (result.acknowledged) {
      return res.status(201).send({
        success: true,
        message: "Message sent successfully",
      });
    }
  } catch (error) {
    console.log("Submit Contact Query Error:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let FetchContactQueries = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("contactQueries");

    let queries = await collection
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).send({
      success: true,
      data: queries,
    });
  } catch (error) {
    console.log("Fetch Contact Queries Error:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

module.exports = { SubmitContactQuery, FetchContactQueries };